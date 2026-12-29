package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"html/template"
	"os"
	"path/filepath"
)

func main() {
	templatePath := flag.String("template", "contract.tmpl.html", "caminho do template Go HTML")
	dataPath := flag.String("data", "contrato-inicial.json", "caminho do JSON com os campos do contrato")
	outputPath := flag.String("output", "index.html", "caminho do HTML de saída")
	flag.Parse()

	if err := render(*templatePath, *dataPath, *outputPath); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func render(templatePath, dataPath, outputPath string) error {
	raw, err := os.ReadFile(dataPath)
	if err != nil {
		return err
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	if fields == nil {
		return fmt.Errorf("o JSON deve conter um objeto de campos do contrato")
	}
	if fields["ContractType"] == "renewal" {
		summary, ok := fields["PartnershipSummaryHTML"].(string)
		if !ok {
			return fmt.Errorf("PartnershipSummaryHTML deve ser texto no contrato de renovação")
		}
		fields["PartnershipSummaryHTML"] = SanitizeSummaryHTML(summary)
	}

	tmpl, err := template.New(filepath.Base(templatePath)).
		Option("missingkey=error").
		ParseFiles(templatePath)
	if err != nil {
		return err
	}
	file, err := os.Create(outputPath)
	if err != nil {
		return err
	}
	defer file.Close()
	return tmpl.Execute(file, fields)
}
