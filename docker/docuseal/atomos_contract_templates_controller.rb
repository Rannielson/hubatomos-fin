# frozen_string_literal: true

module Api
  class AtomosContractTemplatesController < ApiBaseController
    ROLES = %w[Contratada Contratante].freeze
    MAX_PDF_SIZE = 2.megabytes
    PdfFile = Struct.new(:original_filename, :content_type)

    def create
      template = current_account.templates.build(author: current_user, shared_link: false, source: 'api')
      authorize!(:create, template)
      return head :unauthorized if request.headers['X-Auth-Token'].blank?

      encoded = params[:document_base64]
      reference = params[:reference].to_s
      filename = params[:filename].to_s
      unless encoded.is_a?(String) && encoded.bytesize.between?(8, 4 * ((MAX_PDF_SIZE + 2) / 3)) &&
             reference.match?(/\A[0-9a-f-]{36}\z/) && filename.match?(/\A[A-Za-z0-9-]{1,90}\.pdf\z/)
        return head :unprocessable_content
      end

      data = Base64.strict_decode64(encoded)
      return head :unprocessable_content unless data.bytesize <= MAX_PDF_SIZE && data.start_with?('%PDF-')
      file = PdfFile.new(filename, 'application/pdf')

      areas, page_count = signature_areas(data)
      return render json: { error: 'Signature positions were not found' }, status: :unprocessable_content unless areas

      template.name = 'ÁtomosChat - ' + file.original_filename.delete_suffix('.pdf').first(100)
      template.external_id = "atomoshub-contract-#{reference}"
      template.submitters = ROLES.map { |name| { 'name' => name, 'uuid' => SecureRandom.uuid } }

      Template.transaction do
        Templates.maybe_assign_access(template)
        template.save!
        document = Templates::CreateAttachments.create_document(template, file, data, {})
        document.metadata['pdf'] = { 'number_of_pages' => page_count }
        document.save!
        template.schema = [{ 'attachment_uuid' => document.uuid, 'name' => file.original_filename }]
        template.fields = template.submitters.zip(areas).map do |role, area|
          { 'uuid' => SecureRandom.uuid, 'submitter_uuid' => role['uuid'], 'name' => "Assinatura da #{role['name']}",
            'type' => 'signature', 'required' => true, 'areas' => [area.merge('attachment_uuid' => document.uuid)] }
        end
        template.save!
      end

      # Previews are rendered on demand by DocuSeal.
      render json: { id: template.id, name: template.name, submitters: template.submitters }
    rescue Pdfium::PdfiumError, ArgumentError
      head :unprocessable_content
    end

    private

    def current_user
      token = request.headers['X-Auth-Token']
      return if token.blank?

      @atomos_user ||= User.joins(:access_token).active.find_by(access_token: { sha256: Digest::SHA256.hexdigest(token) })
    end

    def signature_areas(data)
      pdf = Pdfium::Document.open_bytes(data)
      return if pdf.encrypted? || !pdf.page_count.between?(1, 30)

      page = pdf.get_page(pdf.page_count - 1)
      letters = page.text_nodes.reject { |node| node.content.match?(/\s/) }
      content = letters.map(&:content).join
      anchors = ROLES.map do |role|
        position = content.rindex(role.upcase)
        position && letters[position]
      end
      left, right = anchors
      return unless left && right && left.x.between?(0.05, 0.18) && right.x.between?(0.5, 0.62) &&
                    (left.y - right.y).abs < 0.012 && left.y.between?(0.20, 0.90)

      areas = anchors.map do |anchor|
        { 'page' => pdf.page_count - 1, 'x' => anchor.x, 'y' => anchor.y - 0.067, 'w' => 0.31, 'h' => 0.052 }
      end
      [areas, pdf.page_count]
    ensure
      page&.close
      pdf&.close
    end
  end
end
