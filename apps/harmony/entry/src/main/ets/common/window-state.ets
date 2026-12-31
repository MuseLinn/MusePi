import { AppStorageV2 } from '@kit.ArkUI';

/**
 * Window and configuration events, shared between the ability and the page.
 *
 * These were `AppStorage` keys: `EntryAbility` published them and `Index` bound
 * them with `@StorageLink`. V2 has no `@StorageLink`, and its replacement is not
 * a like-for-like key-value store — `AppStorageV2.connect()` needs a CLASS, so
 * the values live here as `@Trace` fields on one `@ObservedV2` singleton.
 *
 * The two sides use it differently, and that is the point:
 *
 * - `EntryAbility` (a plain class, outside the UI tree) reads the singleton and
 *   writes fields. `@Trace` makes those writes observable without a UI owner.
 * - `Index` holds the same singleton and `@Monitor`s the fields it reacts to.
 *   A monitor on `'window.pendingDeepLink'` reaches into the object, so one
 *   instance serves both and there is no second copy to keep in sync.
 *
 * `connect()` is called from both sides with the same key, so whichever runs
 * first creates the object and the other attaches to it — the ability usually
 * wins, because it runs before the page exists.
 */
@ObservedV2
export class WindowState {	/** A deep link or launcher shortcut waiting to be consumed by the page. */
	@Trace pendingDeepLink: string = '';
	/** JSON array of share payloads waiting for `consumePendingShare`. */
	@Trace pendingShareJson: string = '[]';
	/** Bumped whenever a share Want is queued so Index can wake the page. */
	@Trace pendingShareSeq: number = 0;
	/** JSON array of `{requestId, approve}` actions from notification buttons. */
	@Trace pendingApprovalJson: string = '[]';
	/** Bumped whenever an approval action is queued so Index can wake the page. */
	@Trace pendingApprovalSeq: number = 0;
	/** Four-arm inset JSON from the window's avoid areas. */
	@Trace systemInsets: string = '{"top":0,"bottom":0,"left":0,"right":0}';
	/** Window size in vp, seeded for the first layout pass. */
	@Trace windowSizeVp: string = '';
	/** OS colour mode (`dark` / `light`). */
	@Trace systemColorMode: string = 'dark';
	/** Foldable form (`unknown|folded|expanded|half|dual`). */
	@Trace foldForm: string = 'unknown';
	/**
	 * Hinge band JSON (`CreaseRect` in vp), or '' when the platform reports no
	 * crease. Published beside `foldForm` because a rotation can flip the hinge
	 * orientation without changing the form — the page must re-render on either.
	 */
	@Trace foldCrease: string = '';
	/** Resolved page scheme — drives the window background and the bar icons. */
	@Trace themeDark: boolean = true;
	/**
	 * Whether `themeDark` has been set once at boot.
	 *
	 * The ability publishes the SYSTEM scheme on create, and the page publishes
	 * the RESOLVED one (the user may follow system or pin light/dark). Without
	 * this flag the ability's value would overwrite the page's on every config
	 * change, which is exactly the drift the old
	 * `AppStorage.get('themeDark') === undefined` guard prevented.
	 */
	@Trace themeDarkBooted: boolean = false;
	/** Soft-keyboard height in px (0 = no IME). */
	@Trace imeHeightPx: number = 0;
	/**
	 * Current `window.WindowStatusType` (0 UNDEFINED, 1 FULL_SCREEN,
	 * 2 MAXIMIZE, 3 MINIMIZE, 4 FLOATING, 5 SPLIT_SCREEN), published by
	 * EntryAbility at startup and on `windowStatusChange`.
	 */
	@Trace windowStatus: number = 0;
	/**
	 * True when the system freeform titlebar decor is hidden
	 * (`setWindowDecorVisible(false)`) and MusePi integrates its own chrome
	 * right up to the top edge beside the floating 3-button cluster.
	 */
	@Trace decorHidden: boolean = false;
	/** Width (vp) from the right window edge occupied by the 3-button cluster. */
	@Trace titleButtonWidthVp: number = 0;
	/** Height (vp) of the immersive top titlebar / 3-button cluster. */
	@Trace titleButtonHeightVp: number = 0;
	/** HarmonyOS system `Configuration.fontSizeScale` ratio (default 1.0). */
	@Trace systemFontScale: number = 1.0;
}

const WINDOW_STATE_KEY: string = 'musepiWindowState';

/**
 * The one instance for this process.
 *
 * `AppStorageV2.connect` is typed to return `T | undefined`; the default
 * creator is supplied here, so a `undefined` means the store itself failed —
 * in which case a plain instance keeps the ability running rather than
 * throwing on a window event.
 */
export function windowState(): WindowState {
	const shared: WindowState | undefined =
		AppStorageV2.connect(WindowState, WINDOW_STATE_KEY, () => new WindowState());
	return shared ?? new WindowState();
}
