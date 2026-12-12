import { describe, expect, test } from "bun:test";
import {
	getAnnouncedDevServers,
	setAnnouncedDevServers,
	urlsInTerminalOutput,
} from "@musepi/client-core/src/lib/dev-server-announced";

/** The terminal is the source that knows the exact path a dev server serves;
 *  a port scan can only report an origin. These pin the store the browser start
 *  page reads. */
describe("announced dev servers", () => {
	test("keeps the path the dev command printed", () => {
		setAnnouncedDevServers("D:/Projects/app", ["http://localhost:5173/admin/"]);
		expect(getAnnouncedDevServers("D:/Projects/app")).toEqual(["http://localhost:5173/admin/"]);
		setAnnouncedDevServers("D:/Projects/app", []);
	});

	test("normalises separators and trailing slashes so the same folder matches", () => {
		setAnnouncedDevServers("D:\\Projects\\app\\", ["http://localhost:3000/"]);
		expect(getAnnouncedDevServers("D:/Projects/app")).toEqual(["http://localhost:3000/"]);
		setAnnouncedDevServers("D:/Projects/app", []);
	});

	test("a restart replaces the previous set instead of accumulating stale ports", () => {
		setAnnouncedDevServers("D:/Projects/app", ["http://localhost:5173/"]);
		setAnnouncedDevServers("D:/Projects/app", ["http://localhost:5174/"]);
		expect(getAnnouncedDevServers("D:/Projects/app")).toEqual(["http://localhost:5174/"]);
		setAnnouncedDevServers("D:/Projects/app", []);
	});

	test("an unknown folder reads empty", () => {
		expect(getAnnouncedDevServers("D:/Projects/none")).toEqual([]);
	});

	test("extracts every distinct URL from one chunk, in order", () => {
		const chunk =
			"  VITE ready\n  Local: http://localhost:5173/\n  Network: http://192.168.1.5:5173/\n repeated http://localhost:5173/";
		expect(urlsInTerminalOutput(chunk)).toEqual(["http://localhost:5173/", "http://192.168.1.5:5173/"]);
	});

	test("ignores output with no URL", () => {
		expect(urlsInTerminalOutput("compiled successfully in 812ms")).toEqual([]);
	});
});
