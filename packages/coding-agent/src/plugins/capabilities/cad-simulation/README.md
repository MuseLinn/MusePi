# CAD and Simulation

Provides parametric 3D CAD, PCB/ECAD, SPICE, and FEA workflows backed by real local open-source kernels or commercial desktop suites, paired with an interactive right-panel viewport.

## Key Capabilities

- **Agent Tool** (`cad_simulation`): audit installed tools, inspect artifacts, run CAD scripts, render OpenSCAD models, execute KiCad DRC, run Ngspice simulations, and run CalculiX FEA.
- **Viewport Panel** (`panel.tab.cad-viewport`): interactive right-panel viewer for supported CAD/ECAD/simulation files.
- **File Viewer**: `.step`, `.stp`, `.stl`, `.dxf`, `.s1p`, `.s2p`, `.raw`, `.cir`, `.scad`, `.kicad_pcb`, and `.inp`.
- **Bundled Skills**: `cad-opensource` and `cad-simulation`.

## Configuration

Tool binaries are detected automatically when left empty. Optional overrides:

- `pythonPath`, `freecadPath`, `openscadPath`, `kicadCliPath`, `ngspicePath`, `calculixPath`, `gmshPath`: explicit executable paths.
- `preferCommercial`: prefer installed commercial suites over open-source backends when available.
