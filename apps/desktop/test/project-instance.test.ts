import { describe, expect, test } from "bun:test";
import { type ConnectionTarget, createTarget } from "@musepi/client-core/src/lib/connection/targets";
import { projectDaemonChoice } from "../src/lib/connection/project-instance";

/**
 * Which daemon owns a project.
 *
 * A project is a directory on one machine plus a registry entry in one daemon's
 * config. Picking the wrong daemon writes the entry where the path does not
 * exist, and the mistake only surfaces later as a missing folder — so the rule
 * is decided here, once, and a case nobody can serve is reported rather than
 * approximated.
 */

const buildTarget = (row: ConnectionTarget): ConnectionTarget => createTarget({ ...row, url: row.url });

const SSH: ConnectionTarget = buildTarget({
	id: "t-ssh",
	label: "build-box",
	url: "ws://127.0.0.1:9400",
	kind: "ssh",
	sshHost: "me@build",
});
const LOCAL: ConnectionTarget = { id: "local", label: "local", url: "ws://127.0.0.1:8300", kind: "local" };
const DOCKER: ConnectionTarget = buildTarget({
	id: "t-docker",
	label: "dev container",
	url: "ws://127.0.0.1:9500",
	kind: "docker",
	container: "musepi-dev",
});
const WSL: ConnectionTarget = buildTarget({
	id: "t-wsl",
	label: "Ubuntu",
	url: "ws://127.0.0.1:9600",
	kind: "wsl",
	distro: "Ubuntu-26.04",
});

describe("project daemon", () => {
	test("a local project belongs to the connected daemon", () => {
		expect(
			projectDaemonChoice({ location: "local", environment: "system", host: "" }, [LOCAL, SSH], "local"),
		).toEqual({ kind: "current" });
	});

	test("a remote project on a stored instance asks the shell to switch there", () => {
		const resolution = projectDaemonChoice(
			{ location: "remote", environment: "system", host: "me@build" },
			[LOCAL, SSH],
			"local",
		);
		expect(resolution.kind).toBe("switch");
		expect(resolution.kind === "switch" && resolution.target.id).toBe("t-ssh");
	});

	test("that instance already being connected makes it current", () => {
		expect(
			projectDaemonChoice({ location: "remote", environment: "system", host: "me@build" }, [LOCAL, SSH], "t-ssh"),
		).toEqual({
			kind: "current",
		});
	});

	test("a host that is not an instance has no daemon to own the entry", () => {
		// The row would land in whichever registry the shell happens to be on and
		// resolve its root on a machine the user never reached.
		expect(
			projectDaemonChoice(
				{ location: "remote", environment: "system", host: "me@elsewhere" },
				[LOCAL, SSH],
				"local",
			),
		).toEqual({
			kind: "unreachable",
			host: "me@elsewhere",
			environment: "system",
		});
	});

	test("remote without a host is its own answer, not a guess", () => {
		expect(
			projectDaemonChoice({ location: "remote", environment: "system", host: "   " }, [LOCAL, SSH], "local"),
		).toEqual({
			kind: "missing-host",
		});
	});

	test("a container instance of the same machine is not matched by host alone", () => {
		// Its endpoint is a forwarded container port, not the host's daemon, so
		// matching it by destination would dial the wrong server.
		const container = buildTarget({
			id: "t-docker",
			label: "build container",
			url: "ws://127.0.0.1:9500",
			kind: "docker",
			sshHost: "me@build",
			container: "musepi-dev",
		});
		const resolution = projectDaemonChoice(
			{ location: "remote", environment: "system", host: "me@build" },
			[LOCAL, container],
			"local",
		);
		expect(resolution).toEqual({ kind: "unreachable", host: "me@build", environment: "system" });
	});

	// The environment axis is real wiring, not decoration: each cell resolves
	// to the instance of that kind — or fails named, never borrows another.
	test("local × system belongs to the connected daemon", () => {
		expect(
			projectDaemonChoice({ location: "local", environment: "system", host: "" }, [LOCAL, SSH], "local"),
		).toEqual({ kind: "current" });
	});

	test("local × container switches to the stored container instance", () => {
		const resolution = projectDaemonChoice(
			{ location: "local", environment: "container", host: "musepi-dev" },
			[LOCAL, DOCKER],
			"local",
		);
		expect(resolution.kind).toBe("switch");
		expect(resolution.kind === "switch" && resolution.target.kind).toBe("docker");
	});

	test("local × WSL switches to the stored distro instance", () => {
		const resolution = projectDaemonChoice(
			{ location: "local", environment: "wsl", host: "Ubuntu-26.04" },
			[LOCAL, WSL],
			"local",
		);
		expect(resolution.kind).toBe("switch");
		expect(resolution.kind === "switch" && resolution.target.distro).toBe("Ubuntu-26.04");
	});

	test("remote × system matches the ssh row by host", () => {
		const resolution = projectDaemonChoice(
			{ location: "remote", environment: "system", host: "me@build" },
			[LOCAL, SSH, DOCKER],
			"local",
		);
		expect(resolution.kind).toBe("switch");
		expect(resolution.kind === "switch" && resolution.target.id).toBe("t-ssh");
	});

	test("remote × container matches the container instance by name", () => {
		const resolution = projectDaemonChoice(
			{ location: "remote", environment: "container", host: "musepi-dev" },
			[LOCAL, SSH, DOCKER],
			"local",
		);
		expect(resolution.kind).toBe("switch");
		expect(resolution.kind === "switch" && resolution.target.container).toBe("musepi-dev");
	});

	test("remote × WSL has no instance and fails named instead of borrowing", () => {
		expect(
			projectDaemonChoice(
				{ location: "remote", environment: "wsl", host: "Ubuntu-26.04" },
				[LOCAL, WSL, SSH],
				"local",
			),
		).toEqual({ kind: "unreachable", host: "Ubuntu-26.04", environment: "wsl" });
	});

	test("remote × container disambiguates same-named containers by ssh host", () => {
		const onA = buildTarget({
			id: "t-docker-a",
			label: "dev on a",
			url: "ws://127.0.0.1:9501",
			kind: "docker",
			sshHost: "me@a",
			container: "musepi-dev",
		});
		const onB = buildTarget({
			id: "t-docker-b",
			label: "dev on b",
			url: "ws://127.0.0.1:9502",
			kind: "docker",
			sshHost: "me@b",
			container: "musepi-dev",
		});
		const resolution = projectDaemonChoice(
			{ location: "remote", environment: "container", host: "musepi-dev", transportHost: "me@b" },
			[LOCAL, onA, onB],
			"local",
		);
		expect(resolution.kind).toBe("switch");
		expect(resolution.kind === "switch" && resolution.target.id).toBe("t-docker-b");
	});

	test("an unknown environment fails named rather than falling back to local", () => {
		const choice = { location: "remote", environment: "plan9", host: "x" } as unknown as Parameters<
			typeof projectDaemonChoice
		>[0];
		expect(projectDaemonChoice(choice, [LOCAL, SSH], "local")).toEqual({
			kind: "unreachable",
			host: "x",
			environment: "plan9",
		});
	});
});
