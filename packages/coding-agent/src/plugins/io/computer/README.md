# Computer Use

Allows agents to inspect and operate the host desktop through screenshots, input events, and the accessibility tree.

## Key Capabilities

- **Desktop Interaction**: screenshot capture, pointer/keyboard input, and accessibility tree inspection.
- **Registered Skill**: `computer-use` (guides desktop automation behavior).

## Configuration

- `computer.display`: target display identifier.
- `computer.maxWidth`: maximum screenshot width sent to the model.
- `computer.blockPreview`: hide preview thumbnails when running desktop actions.
- `computer.blockAnimations`: suppress desktop action animations.
- `computer.blockSystemInput`: block real system input events while enabled.
