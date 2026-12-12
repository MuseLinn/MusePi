/**
 * The room settings pane lives with the shared components now: the chat surface
 * opens the same pane from a room's own conversation, and a host component must
 * not reach into a plugin. This re-export keeps the plugin's imports working.
 */
export {
	memberRefusal,
	RoomSettingsPane,
	type RoomSettingsValue,
	responderFor,
	roomAdmins,
	todoElementFor,
	withRoomChange,
} from "@musepi/client-ui-agents/src/client/RoomSettingsPane";
