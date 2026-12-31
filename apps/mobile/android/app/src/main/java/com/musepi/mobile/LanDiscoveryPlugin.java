package com.musepi.mobile;

import android.content.Context;
import android.net.wifi.WifiManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.SocketException;
import org.json.JSONObject;

/**
 * LAN discovery listener for the daemon's UDP beacon (see
 * packages/coding-agent/src/collab/lan-beacon.ts): while a scan runs, every
 * beacon datagram on {@link #BEACON_PORT} is reported to the web layer as a
 * "found" event {name, address, pairPort}. A WifiManager multicast lock is
 * held for the scan's lifetime — without it, most Android Wi-Fi stacks drop
 * broadcast traffic before it reaches the socket and discovery finds
 * nothing. The lock needs ACCESS_WIFI_STATE + CHANGE_WIFI_MULTICAST_STATE
 * (both normal permissions, declared in the manifest).
 */
@CapacitorPlugin(name = "LanDiscovery")
public class LanDiscoveryPlugin extends Plugin {
	/** Must match LAN_BEACON_PORT in lan-beacon.ts. */
	private static final int BEACON_PORT = 47653;

	private DatagramSocket socket;
	private WifiManager.MulticastLock multicastLock;
	private Thread receiveThread;

	@PluginMethod
	public void startScan(PluginCall call) {
		if (socket != null && socket.isBound()) {
			call.resolve();
			return;
		}
		try {
			acquireMulticastLock();
			DatagramSocket created = new DatagramSocket(null);
			created.setReuseAddress(true);
			created.bind(new java.net.InetSocketAddress(BEACON_PORT));
			socket = created;
		} catch (Exception e) {
			releaseMulticastLock();
			call.reject("lan discovery unavailable: " + e.getMessage());
			return;
		}
		final DatagramSocket bound = socket;
		receiveThread = new Thread(() -> receiveLoop(bound), "musepi-lan-discovery");
		receiveThread.setDaemon(true);
		receiveThread.start();
		call.resolve();
	}

	@PluginMethod
	public void stopScan(PluginCall call) {
		stopListening();
		call.resolve();
	}

	private void receiveLoop(DatagramSocket bound) {
		byte[] buffer = new byte[512];
		while (socket == bound && !bound.isClosed()) {
			DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
			try {
				bound.receive(packet);
			} catch (SocketException closed) {
				return; // stopScan closed the socket mid-receive
			} catch (Exception e) {
				if (bound.isClosed() || socket != bound) return;
				continue;
			}
			try {
				String text = new String(packet.getData(), packet.getOffset(), packet.getLength(), "UTF-8");
				JSONObject json = new JSONObject(text);
				if (!"musepi".equals(json.optString("app")) || json.optInt("v", 0) != 1) continue;
				JSObject found = new JSObject();
				String name = json.optString("name", "").trim();
				found.put("name", name.isEmpty() ? null : name);
				found.put("address", packet.getAddress().getHostAddress());
				int pairPort = json.optInt("pairPort", 8301);
				found.put("pairPort", pairPort >= 1 && pairPort <= 65535 ? pairPort : 8301);
				notifyListeners("found", found);
			} catch (Exception ignored) {
				// Not a beacon datagram; the port is shared with other LAN chatter.
			}
		}
	}

	private void stopListening() {
		DatagramSocket toClose = socket;
		socket = null;
		if (toClose != null) {
			try {
				toClose.close();
			} catch (Exception ignored) {
			}
		}
		Thread thread = receiveThread;
		receiveThread = null;
		if (thread != null) {
			thread.interrupt();
		}
		releaseMulticastLock();
	}

	private void acquireMulticastLock() {
		try {
			WifiManager wifi = (WifiManager) getContext().getSystemService(Context.WIFI_SERVICE);
			if (wifi == null) return;
			multicastLock = wifi.createMulticastLock("musepi-lan-discovery");
			multicastLock.setReferenceCounted(false);
			multicastLock.acquire();
		} catch (Exception ignored) {
			multicastLock = null;
		}
	}

	private void releaseMulticastLock() {
		try {
			if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
		} catch (Exception ignored) {
		}
		multicastLock = null;
	}

	@Override
	protected void handleOnDestroy() {
		stopListening();
		super.handleOnDestroy();
	}
}
