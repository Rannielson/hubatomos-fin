package main

import (
	"html/template"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// allowedSummaryColors — formas normalizadas (sem espaço, minúsculas) do único tom de
// realce permitido no resumo de parceria: var(--green) do template Noir (#7DC242).
// Inclui a forma rgb() porque o browser SERIALIZA style.color de volta como rgb(...)
// mesmo quando o editor seta um hex (CSSOM normaliza cor pra rgb na hora de ler
// innerHTML) — sem isso todo realce digitado no front seria descartado aqui.
var allowedSummaryColors = map[string]bool{
	"#7dc242":         true,
	"rgb(125,194,66)": true,
}

// voidElements são as tags HTML5 que nunca têm fechamento (nem quando o HTML
// serializado pelo browser omite a barra final, ex. <img src="x"> em vez de
// <img src="x"/>). Excluídas do rastreamento de skipStack: empilhar uma tag
// que nunca fecha travaria o sanitizador em modo "descartar tudo" pro resto
// do documento. <br> já tem tratamento dedicado (é allowlisted) e não entra
// aqui.
var voidElements = map[atom.Atom]bool{
	atom.Area: true, atom.Base: true, atom.Col: true, atom.Embed: true,
	atom.Hr: true, atom.Img: true, atom.Input: true, atom.Link: true,
	atom.Meta: true, atom.Param: true, atom.Source: true, atom.Track: true,
	atom.Wbr: true,
}

// SanitizeSummaryHTML reduz o HTML do resumo de parceria (digitado no editor rich-text
// do front, PartnershipSummaryEditor) a uma allowlist estrita — <b>, <br>, <span
// style="color:#7dc242"> e texto — e descarta qualquer outra tag/atributo. O resultado
// vira template.HTML (pula o auto-escape do html/template), então NUNCA confiar no HTML
// bruto do request, mesmo vindo de um admin autenticado: ele alimenta o Gotenberg
// (Chromium headless) via contract.tmpl.html.
func SanitizeSummaryHTML(raw string) template.HTML {
	var out strings.Builder
	tok := html.NewTokenizer(strings.NewReader(raw))
	openB := 0
	// spanStack rastreia, em ordem de abertura (LIFO), cada <span> atualmente aberta:
	// true = realçada (allowlisted, emite a tag), false = descartada (sem atributo ou
	// cor não permitida — vira "transparente": não emite tag própria, mas o conteúdo e
	// as outras tags dentro dela continuam sendo processados normalmente, igual já
	// acontece com uma <span> descartada no nível raiz). Precisa ser uma pilha, e não
	// um contador como openB: <span> pode aninhar <span>, então uma end tag </span> tem
	// que fechar exatamente a mais recentemente aberta — um contador simples confundiria
	// "quantas estão abertas" com "qual delas esta end tag fecha", fechando a de fora
	// prematuramente quando uma <span> descartada está aninhada dentro de uma realçada.
	var spanStack []bool
	// skipStack rastreia tags não-allowlisted abertas, por nome minúsculo (não
	// por atom.Atom: tags desconhecidas distintas colapsam no mesmo atom.Atom
	// zero-value, o que faria uma end tag de UMA tag desconhecida fechar o
	// escopo de OUTRA). Um end tag só desempilha quando o nome bate
	// exatamente com o topo — uma end tag órfã/desencontrada (sem tag
	// correspondente aberta) é ignorada em vez de encerrar o skip por engano,
	// o que vazaria conteúdo que ainda está dentro da tag real não fechada.
	var skipStack []string
	for {
		tt := tok.Next()
		switch tt {
		case html.ErrorToken:
			for i := len(spanStack) - 1; i >= 0; i-- {
				if spanStack[i] {
					out.WriteString("</span>")
				}
			}
			for ; openB > 0; openB-- {
				out.WriteString("</b>")
			}
			return template.HTML(out.String())
		case html.TextToken:
			if len(skipStack) == 0 {
				out.WriteString(template.HTMLEscapeString(string(tok.Text())))
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			tag, hasAttr := tok.TagName()
			a := atom.Lookup(tag)
			// selfClosing <b>/<span> (sem conteúdo entre abertura e fechamento) não
			// deixa nada aberto — nem emite um par vazio de tags. Um payload
			// adversarial como `<span style="color:#7dc242"/>resto do documento`
			// não pode acabar formatando o resto do documento inteiro só porque
			// nunca veio uma end tag correspondente.
			selfClosing := tt == html.SelfClosingTagToken
			switch a {
			case atom.B:
				if len(skipStack) == 0 && !selfClosing {
					out.WriteString("<b>")
					openB++
				}
			case atom.Br:
				if len(skipStack) == 0 {
					out.WriteString("<br>")
				}
			case atom.Span:
				if len(skipStack) != 0 {
					// já dentro de uma zona de skip alheia; o conteúdo (e esta
					// span) já são descartados por ela, nada a rastrear aqui.
					continue
				}
				color := ""
				if hasAttr {
					color = allowedSpanColor(tok)
				}
				if selfClosing {
					// Vazia por definição (self-closing = sem conteúdo) — não emite
					// nada, igual ao <b/> acima, em vez de um par <span>...</span>
					// sem efeito visual mas ainda assim presente no HTML final.
					continue
				}
				isReal := color != ""
				if isReal {
					out.WriteString(`<span style="color:` + color + `">`)
				}
				spanStack = append(spanStack, isReal)
			default:
				// Empilha em StartTagToken E SelfClosingTagToken: browsers ignoram a
				// barra final "/" em elementos não-void (não é sintaxe HTML válida
				// ali), então "<script/>" tokeniza como SelfClosingTagToken mas ainda
				// assim é seguido por um EndTagToken real mais adiante. Restringir a
				// StartTagToken deixava esse caso sem push — o conteúdo entre
				// "<script/>" e "</script>" vazava sem supressão. voidElements segue
				// sendo o que evita o travamento em modo skip: elementos genuinamente
				// void nunca têm end tag, então nunca devem empilhar.
				if !voidElements[a] {
					skipStack = append(skipStack, string(tag))
				}
			}
		case html.EndTagToken:
			tag, _ := tok.TagName()
			name := string(tag)
			// Um match no skipStack tem prioridade sobre o tratamento por atom
			// abaixo: a end tag de uma tag desconhecida desempilha aqui, sem cair
			// no case de <b>/<span> por engano (nomes distintos nunca colidem,
			// mas isso documenta a ordem de prioridade).
			if n := len(skipStack); n > 0 && skipStack[n-1] == name {
				skipStack = skipStack[:n-1]
				continue
			}
			switch atom.Lookup(tag) {
			case atom.B:
				if openB > 0 {
					out.WriteString("</b>")
					openB--
				}
			case atom.Span:
				if n := len(spanStack); n > 0 {
					real := spanStack[n-1]
					spanStack = spanStack[:n-1]
					if real {
						out.WriteString("</span>")
					}
				}
			}
		}
	}
}

// allowedSpanColor lê o atributo style do <span> corrente do tokenizer e devolve o hex
// canônico "#7dc242" se a cor bater com allowedSummaryColors; "" caso contrário (span
// descartado pelo chamador).
func allowedSpanColor(tok *html.Tokenizer) string {
	for {
		key, val, more := tok.TagAttr()
		if string(key) == "style" {
			for _, decl := range strings.Split(string(val), ";") {
				k, v, ok := strings.Cut(decl, ":")
				if ok && strings.ToLower(strings.TrimSpace(k)) == "color" {
					c := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(v), " ", ""))
					if allowedSummaryColors[c] {
						return "#7dc242"
					}
				}
			}
		}
		if !more {
			return ""
		}
	}
}
