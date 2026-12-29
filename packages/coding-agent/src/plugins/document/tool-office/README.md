# Office

Reads, renders, converts, and recalculates Word, Excel, and PowerPoint documents.

## Key Capabilities

- **`office_render`**: renders document pages or slides as images (bounded by `maxImages` and `maxBytes`).
- **`office_convert`**: extracts and converts document contents to text (bounded by `maxChars`).
- **`office_recalculate`**: recalculates spreadsheet formulas.

Each tool is admitted after an Office activation skill is loaded.

## Configuration

- `activationSkills`: list of skill names that admit the Office tools.
- `maxChars`: maximum converted text length returned by `office_convert`.
- `maxImages`: maximum image count rendered by `office_render`.
- `maxBytes`: maximum rendered output byte budget for `office_render`.
