/**
 * HarmonyOS 7 (API 26) on-demand image super-resolution.
 *
 * Lifecycle is create() → process({ inputData: { pixelMap } }) → destroy().
 * Compatibility is gated by sdkApiVersion >= 26, a runtime symbol check, and
 * a pre-creation probe. The VisionBase capability query alone is not
 * trusted: it returns true on some pre-API-26 devices.
 *
 * One process() at a time. Every PixelMap, ImageSource, and packer is
 * released in `finally`. The original encoded payload is never mutated.
 */
import { imageSuperResolution, visionBase } from '@kit.CoreVisionKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import {
	ImageSrCapability,
	availableCapability,
	classifyImageSrError,
	downsampleForImageSr,
	imageSrApiSupported,
	imageSrInputLegal,
	imageSrOutputSize,
	parseDataUrlPayload,
	unavailableCapability,
} from './image-sr-policy';

interface ImageSrNativeResult {
	ok: boolean;
	dataUrl?: string;
	width?: number;
	height?: number;
	inputWidth?: number;
	inputHeight?: number;
	scaled?: boolean;
	error?: string;
	code?: number;
}

function errorCodeOf(error: Object): number {
	const err = error as BusinessError;
	return typeof err.code === 'number' ? err.code : -1;
}

function hasAnalyzerSymbol(): boolean {
	try {
		return typeof imageSuperResolution !== 'undefined' &&
			typeof imageSuperResolution.ImageSRAnalyzer !== 'undefined' &&
			typeof imageSuperResolution.ImageSRAnalyzer.create === 'function';
	} catch (_e) {
		return false;
	}
}

async function releaseQuietly(target: { release: () => Promise<void> } | null): Promise<void> {
	if (target === null) {
		return;
	}
	try {
		await target.release();
	} catch (_e) {
		// Release is best-effort; a second release must not throw into the bridge.
	}
}

async function destroyQuietly(analyzer: imageSuperResolution.ImageSRAnalyzer | null): Promise<void> {
	if (analyzer === null) {
		return;
	}
	try {
		await analyzer.destroy();
	} catch (_e) {
		// Destroy is best-effort after a failed create/process.
	}
}

export class ImageSrService {
	private busy: boolean = false;
	private generation: number = 0;
	private probed: ImageSrCapability | null = null;

	public cancel(): void {
		this.generation += 1;
	}

	public async capabilityJson(): Promise<string> {
		const capability = await this.probe();
		return JSON.stringify(capability);
	}

	public async probe(): Promise<ImageSrCapability> {
		if (this.probed !== null) {
			return this.probed;
		}
		const api = deviceInfo.sdkApiVersion;
		if (!imageSrApiSupported(api)) {
			this.probed = unavailableCapability(api, 'api');
			return this.probed;
		}
		if (!hasAnalyzerSymbol()) {
			this.probed = unavailableCapability(api, 'symbol');
			return this.probed;
		}
		let analyzer: imageSuperResolution.ImageSRAnalyzer | null = null;
		try {
			analyzer = await imageSuperResolution.ImageSRAnalyzer.create();
			this.probed = availableCapability(api);
			return this.probed;
		} catch (e) {
			const code = errorCodeOf(e as Object);
			this.probed = unavailableCapability(api, classifyImageSrError(code), code);
			return this.probed;
		} finally {
			await destroyQuietly(analyzer);
		}
	}

	public async superResolve(dataUrl: string): Promise<string> {
		const capability = await this.probe();
		if (!capability.available) {
			return JSON.stringify({ ok: false, error: capability.reason, code: capability.code } as ImageSrNativeResult);
		}
		if (this.busy) {
			return JSON.stringify({ ok: false, error: 'busy' } as ImageSrNativeResult);
		}
		const payload = parseDataUrlPayload(dataUrl);
		if (payload === null) {
			return JSON.stringify({ ok: false, error: 'payload' } as ImageSrNativeResult);
		}

		this.busy = true;
		const token = this.generation;
		let source: image.ImageSource | null = null;
		let inputMap: image.PixelMap | null = null;
		let outputMap: image.PixelMap | null = null;
		let analyzer: imageSuperResolution.ImageSRAnalyzer | null = null;
		let packer: image.ImagePacker | null = null;
		try {
			const helper = new util.Base64Helper();
			const bytes = helper.decodeSync(payload);
			const encoded = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
			source = image.createImageSource(encoded);
			const info = await source.getImageInfo(0);
			const fitted = downsampleForImageSr(info.size.width, info.size.height);
			if (!imageSrInputLegal(fitted.width, fitted.height) &&
				(info.size.width <= 16 || info.size.height <= 16)) {
				return JSON.stringify({
					ok: false,
					error: 'too_small',
					inputWidth: info.size.width,
					inputHeight: info.size.height,
				} as ImageSrNativeResult);
			}
			const decodeOpts: image.DecodingOptions = {};
			if (fitted.scaled || !imageSrInputLegal(info.size.width, info.size.height)) {
				decodeOpts.desiredSize = { width: fitted.width, height: fitted.height };
			}
			inputMap = await source.createPixelMap(decodeOpts);
			const decoded = await inputMap.getImageInfo();
			if (!imageSrInputLegal(decoded.size.width, decoded.size.height)) {
				return JSON.stringify({
					ok: false,
					error: 'bounds',
					inputWidth: decoded.size.width,
					inputHeight: decoded.size.height,
				} as ImageSrNativeResult);
			}

			analyzer = await imageSuperResolution.ImageSRAnalyzer.create();
			if (token !== this.generation) {
				return JSON.stringify({ ok: false, error: 'cancelled' } as ImageSrNativeResult);
			}
			const imageData: visionBase.ImageData = { pixelMap: inputMap };
			const request: visionBase.Request = { inputData: imageData };
			const response = await analyzer.process(request);
			if (token !== this.generation) {
				outputMap = response.pixelMap;
				return JSON.stringify({ ok: false, error: 'cancelled' } as ImageSrNativeResult);
			}
			outputMap = response.pixelMap;
			const outInfo = await outputMap.getImageInfo();
			const expected = imageSrOutputSize(decoded.size.width, decoded.size.height);
			packer = image.createImagePacker();
			const packed = await packer.packToData(outputMap, { format: 'image/jpeg', quality: 92 });
			const encoded = helper.encodeToStringSync(new Uint8Array(packed));
			const result: ImageSrNativeResult = {
				ok: true,
				dataUrl: `data:image/jpeg;base64,${encoded}`,
				width: outInfo.size.width > 0 ? outInfo.size.width : expected.width,
				height: outInfo.size.height > 0 ? outInfo.size.height : expected.height,
				inputWidth: decoded.size.width,
				inputHeight: decoded.size.height,
				scaled: fitted.scaled,
			};
			return JSON.stringify(result);
		} catch (e) {
			const code = errorCodeOf(e as Object);
			return JSON.stringify({
				ok: false,
				error: classifyImageSrError(code),
				code: code,
			} as ImageSrNativeResult);
		} finally {
			await destroyQuietly(analyzer);
			await releaseQuietly(outputMap);
			await releaseQuietly(inputMap);
			await releaseQuietly(source);
			if (packer !== null) {
				try {
					await packer.release();
				} catch (_e) {
					// Packer release is best-effort.
				}
			}
			this.busy = false;
		}
	}
}

export const imageSrService: ImageSrService = new ImageSrService();
