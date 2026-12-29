# Office

支持读取、渲染、转换与重算 Word、Excel 与 PowerPoint 文档。

## 核心能力

- **`office_render`**：将文档页面或幻灯片渲染为图片（受 `maxImages` 与 `maxBytes` 限制）。
- **`office_convert`**：提取并转换文档内容为文本（受 `maxChars` 限制）。
- **`office_recalculate`**：重新计算电子表格公式。

上述工具在加载对应的 Office 激活技能后准入。

## 配置

- `activationSkills`：用于准入 Office 工具的技能名称列表。
- `maxChars`：`office_convert` 返回的最大文本长度。
- `maxImages`：`office_render` 渲染的最大图片数量。
- `maxBytes`：`office_render` 输出的最大字节数。
