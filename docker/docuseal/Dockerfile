FROM docuseal/docuseal@sha256:a04d43bf6367d92f4e056c5fa289d315170f48cf48e1066979e0b12d4085188d
COPY atomos_contract_templates_controller.rb /app/app/controllers/api/atomos_contract_templates_controller.rb
RUN sed -i "/namespace :api, defaults: { format: :json } do/a\    post 'atomoshub/contract_templates', to: 'atomos_contract_templates#create'" /app/config/routes.rb
RUN printf '\nRails.application.config.filter_parameters += [:document_base64]\n' > /app/config/initializers/atomoshub_params.rb
