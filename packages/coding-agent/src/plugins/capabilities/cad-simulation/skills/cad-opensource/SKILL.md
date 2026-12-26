---
name: cad-opensource
description: >-
  Zero-license open-source CAD, 3D printing, PCB/DRC, SPICE, and FEA workflows
  using Build123d, CadQuery, FreeCAD, OpenSCAD, KiCad CLI, Ngspice, Gmsh, and
  CalculiX through real isolated subprocesses.
---

# Open-Source CAD, ECAD & CAE (`cad-opensource`)

Use open-source kernels when explicitly requested or when no commercial desktop suite is active. Confirm availability first via `cad_simulation(action="audit")`.

## 1. Strict Real-Kernel & Process Isolation Rules

- Keep `STRICT_REAL_SOLVE = true`: execute genuine native CLIs (`freecadcmd`, `openscad`, `kicad-cli`, `ngspice`, `ccx`, `gmsh`) and isolated Python packages (`build123d`, `cadquery`, `ezdxf`) strictly inside workspace-contained paths.
- Never run bare `python` on Windows (which may trigger the Microsoft Store stub). Configure `pythonPath` in plugin settings to an isolated venv Python executable.
- Process-isolated GPL/LGPL CLI binaries are optional user-managed tools, never hard dependencies. Report `tool_unavailable` with remediation hints when absent.

## 2. Modeling & Solver Guidance

- **Build123d / CadQuery (`run_cad_script`)**: Export `.step` and `.stl` artifacts, apply fillets/chamfers after booleans, keep cutter solids isolated with `Mode.PRIVATE`, and inspect generated `.stl`/`.step` artifacts with `inspect_artifact`.
- **OpenSCAD (`openscad_render`)**: Compile `.scad` CSG models to `.stl` or `.png` with explicit `-D` defines (`definesJson`); generated `.stl` files are inspected automatically for exact triangle count, AABB, signed-tetrahedra volume, and surface area.
- **KiCad PCB (`kicad_drc`)**: Run `kicad-cli pcb drc --format json` and verify parsed `violationCount == 0` and `unconnectedCount == 0` directly from the emitted JSON report.
- **Ngspice (`ngspice_sim`)**: Execute `.cir` netlists in batch mode (`ngspice -b`) and pass `rawOutputPath` to parse real `.raw` variable headers and preview points.
- **CalculiX / Gmsh (`calculix_fea`)**: Execute raw `.inp` decks directly with `ccx` (consistent unit system: `mm`, `N`, `MPa = N/mm^2`, density `tonne/mm^3 = kg/m^3 * 1e-12`, thermal power `mW = W * 1000`). Review real `.sta`, `.dat`, and `.frd` outputs for convergence and equilibrium before reporting stress or deflection.

## 3. Verification via Fresh Renders

- Never claim a geometry change, clearance fix, or FEA convergence without re-running the kernel and inspecting fresh artifact measurements and renders in the CAD viewport (`action="open_viewport"`).
