/** Loopback daemon WebSocket URL, including the per-boot bearer token. */
export function daemonWsUrl(daemon: { wsPort?: number; wsToken?: string }): string {
	if (!daemon.wsPort) throw new Error("daemon has no wsPort");
	const token = daemon.wsToken ? `?token=${encodeURIComponent(daemon.wsToken)}` : "";
	return `ws://127.0.0.1:${daemon.wsPort}${token}`;
}
