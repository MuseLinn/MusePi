/**
 * Numeric assembly version for the Windows installer host.
 *
 * .NET's AssemblyVersion / AssemblyFileVersion attributes only accept
 * `major.minor.build.revision` (each 0–65534). Passing a semver prerelease
 * straight through (e.g. `0.8.3-beta.1` → `0.8.3-beta.1.0`) fails csc with
 * CS0647, which blocked the first beta packaging run. Stable versions map to
 * revision 0; numbered betas map their number into the revision field. The
 * full product version still travels in AssemblyInformationalVersion, which
 * the installer host reports as ProductVersion.
 */
export function installerHostAssemblyVersion(version) {
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.([1-9]\d*))?$/.exec(String(version ?? "").trim());
	if (!match) {
		throw new Error(`cannot derive installer host assembly version from "${version}"`);
	}
	const parts = [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? Number(match[4]) : 0];
	if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 65534)) {
		throw new Error(`installer host assembly version part out of range for "${version}"`);
	}
	return parts.join(".");
}
