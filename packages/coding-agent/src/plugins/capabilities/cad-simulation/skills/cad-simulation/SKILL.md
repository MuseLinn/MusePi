---
name: cad-simulation
description: >-
  Enterprise CAE (FEA, CFD, thermal, multiphysics), EM/SI/PI/RF simulation,
  Touchstone S-parameter inspection (.s1p/.s2p), commercial MCAD/ECAD routing,
  and strict real-kernel discipline.
---

# CAD & Simulation (`cad-simulation`)

Run `cad_simulation` with `action="audit"` first to check installed open-source kernels and read-only commercial suite availability before starting any MCAD, ECAD, SPICE, or FEA workflow.

## 1. Strict Real-Kernel Discipline (`STRICT_REAL_SOLVE = true`)

- Never fabricate volume, mass, surface area, bounding boxes, stress, modal frequency, factor of safety, DRC counts, or SPICE waveforms.
- Every geometric measurement, simulation result, and design-rule report must come directly from a real local kernel or a real parsed artifact (`inspect_artifact`).
- When a required kernel returns `status: "tool_unavailable"`, report the missing tool and its remediation path honestly. Do not approximate missing solver output or substitute image-generation models for CAD geometry renders.

## 2. Pro-First Routing Policy

- When `preferCommercial` is `true` and a commercial suite is detected (for example SOLIDWORKS, Siemens NX, PTC Creo, Autodesk Fusion, Altium Designer, or ANSYS), do not silently substitute an open-source kernel for a requested commercial workflow.
- Report which suite is detected vs. which open-source kernels are ready, and ask before switching kernels when the user requested a specific vendor toolchain.
- Never compile or inject unsigned desktop CAD/BIM add-ins or launch commercial binaries implicitly.

## 3. Artifact Inspection & Verification

- Use `action="inspect_artifact"` for real pure-TypeScript inspection of `.stl` (binary & ASCII), `.step`/`.stp`, `.dxf`, `.s1p`/`.s2p` Touchstone, `.raw`, and `.cir` files inside the workspace.
- Open the right-panel viewport via `action="open_viewport"` (with optional `filePath`) to inspect STL wireframes, DXF layers/segments, kernel status badges, and simulation logs/waveforms.
- Verify geometry edits with fresh kernel outputs and viewport inspection before claiming alignment, clearance, or convergence.
