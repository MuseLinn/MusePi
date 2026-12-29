# CAD 与仿真

提供参数化 3D CAD、PCB/ECAD、SPICE 与 FEA 工作流，由真实的本地开源内核或商业桌面套件驱动，并配套右侧交互式视口面板。

## 核心能力

- **Agent 工具**（`cad_simulation`）：审计已安装工具、检查产物、运行 CAD 脚本、渲染 OpenSCAD 模型、执行 KiCad DRC、运行 Ngspice 仿真与 CalculiX FEA。
- **视口面板**（`panel.tab.cad-viewport`）：在右侧面板交互式查看受支持的 CAD/ECAD/仿真文件。
- **文件关联**：`.step`、`.stp`、`.stl`、`.dxf`、`.s1p`、`.s2p`、`.raw`、`.cir`、`.scad`、`.kicad_pcb` 与 `.inp`。
- **内置技能**：`cad-opensource` 与 `cad-simulation`。

## 配置

留空时自动检测本地工具可执行文件。可选覆盖项：

- `pythonPath`、`freecadPath`、`openscadPath`、`kicadCliPath`、`ngspicePath`、`calculixPath`、`gmshPath`：手动指定对应可执行文件路径。
- `preferCommercial`：同时可用时优先使用已安装的商业套件而非开源后端。
