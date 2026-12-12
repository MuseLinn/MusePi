/**
 * Desktop message-tree navigation (TUI tree-selector parity): a floating
 * searchable panel listing the session's message tree by parentId structure.
 *
 * This used to build its own turn-grouped tree from the linear entry stream
 * (premise: "wire entries carry no parentId") — with daemon-stamped parentIds
 * that premise is false, and the linear grouping drew every re-answer branch
 * as a fresh sequential turn: the fork structure was simply wrong. The panel
 * now shares the trajectory panel's tree mode wholesale: same
 * `buildMessageTree` projection, same `TreeNodeRow`, same git-style lane
 * gutter (`computeTreeGraph`/`treeGutterGeometry`) — one implementation, two
 * hosts. Differences that remain are host-level only: this panel is a
 * locator popover (jump on row click, search + filter modes at the top),
 * the right panel is a persistent dock.
 *
 * Actions keep the panel's own semantics: user rows offer 撤回
 * (`onRevertTo`, guarded backfill via ChatView's rewind path), non-user rows
 * offer 切换 (`onSwitchTo`, pure leaf move), every row offers 分叉.
 */
import { t } from "@musepi/client-core";
import {
	buildMessageTree,
	flattenMessageTree,
	type MessageTreeNode,
	treeKindOf,
	treeTextOf,
} from "@musepi/client-core/src/lib/message-tree";
import {
	computeTreeGraph,
	TreeGutter,
	TreeNodeRow,
	treeGutterGeometry,
} from "@musepi/client-ui-conversation/src/client/trajectory-tree";
import { Icon } from "@musepi/client-ui-primitives";
import type { SessionEntry } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

/** Empty tree for the closed panel (P1-12): the component stays mounted,
 *  but with the panel closed the tree/filter/full render must not run on
 *  every streaming frame. */
const EMPTY_ROOTS: MessageTreeNode[] = [];

/** 消息树可见性过滤(TUI tree-selector FilterMode 同款语义)。 */
export type TreeFilterMode = "default" | "no-tools" | "user-only" | "labeled-only" | "all";

/** Raw user-message text for the composer backfill (TUI navigateTree
 *  parity: re-answering a user node loads its exact text, newlines kept). */
function rawUserText(entry: unknown): string {
	if (!entry || typeof entry !== "object") return "";
	const e = entry as { type?: unknown; message?: { role?: unknown; content?: unknown } };
	if (e.type !== "message" || e.message?.role !== "user") return "";
	const content = e.message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b): b is { type: "text"; text: string } => b?.type === "text")
		.map(b => b.text)
		.join("\n");
}

export function MessageTreeButton({
	entries,
	onJump,
	onNavigateTo,
	onFork,
	onRevertTo,
	onSwitchTo,
	activePathIds,
}: {
	entries: readonly SessionEntry[];
	/** Jump the transcript to this entry (Transcript jumpRequest). */
	onJump(entryId: string): void;
	/** Row click switches the session leaf to this node (TUI /tree parity,
	 *  session.branchAt). Falls back to onJump (pure scroll) when absent. */
	onNavigateTo?(entry: SessionEntry): void;
	/** Fork a NEW session starting from this node (TUI navigateTree parity). */
	onFork?(entry: SessionEntry, text: string | undefined, includeTarget: boolean): void;
	/** 撤回到此消息(user 节点:branchAt 到父级 + 草稿回填,守卫见 ChatView)。 */
	onRevertTo?(entry: SessionEntry): void;
	/** 切换到此分支(非 user 节点:纯 leaf 移动,不回填草稿)。 */
	onSwitchTo?(entry: SessionEntry): void;
	/** 活动路径 id 集(与画布/轨迹同源):在路径上 = 常显,离路径淡显。 */
	activePathIds?: ReadonlySet<string>;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const [q, setQ] = useState("");
	const [filterMode, setFilterMode] = useState<TreeFilterMode>("default");
	const inputRef = useRef<HTMLInputElement | null>(null);
	const toggleRef = useRef<HTMLButtonElement | null>(null);
	const panelRef = useRef<HTMLDivElement | null>(null);
	// P1-12: gated on `open` — the panel is permanently mounted, and with it
	// closed the full tree build ran on EVERY streaming frame (entries
	// identity changes per content upsert). Closed panel renders nothing,
	// so the empty tree is behaviourally identical.
	const roots = useMemo(() => (open ? buildMessageTree(entries) : EMPTY_ROOTS), [open, entries]);
	const graph = useMemo(() => computeTreeGraph(roots), [roots]);
	const allRows = useMemo(() => flattenMessageTree(roots), [roots]);
	const entryById = useMemo(() => new Map(allRows.map(r => [r.node.id, r.node.entry as SessionEntry])), [allRows]);
	// Filter modes + text search at the ROW level (TUI tree-selector parity):
	// a row survives the query if it matches or has a matching descendant;
	// ancestors of matches stay so the hit's lineage remains readable.
	const rows = useMemo(() => {
		if (!open) return [];
		let r = allRows;
		if (filterMode === "user-only") r = r.filter(row => treeKindOf(row.node.entry) === "user");
		else if (filterMode === "no-tools") r = r.filter(row => treeKindOf(row.node.entry) !== "toolResult");
		else if (filterMode === "labeled-only") r = r.filter(row => treeTextOf(row.node.entry).trim().length > 0);
		const needle = q.trim().toLowerCase();
		if (needle) {
			const keep = new Set<string>();
			for (let i = r.length - 1; i >= 0; i--) {
				const row = r[i]!;
				if (
					treeTextOf(row.node.entry).toLowerCase().includes(needle) ||
					row.node.children.some(c => keep.has(c.id))
				) {
					keep.add(row.node.id);
				}
			}
			r = r.filter(row => keep.has(row.node.id));
		}
		return r;
	}, [open, allRows, filterMode, q]);
	const gutterGeom = useMemo(() => treeGutterGeometry(rows, graph), [rows, graph]);
	// 当前位置链:优先父组件传入的 activePathIds(与画布/轨迹同源);未提供时
	// 回退到"末子节点下行"的线性尾部链。
	const currentIds = useMemo(() => {
		if (activePathIds) return activePathIds;
		const ids = new Set<string>();
		let node: MessageTreeNode | undefined = roots[roots.length - 1];
		while (node) {
			ids.add(node.id);
			node = node.children[node.children.length - 1];
		}
		return ids;
	}, [roots, activePathIds]);

	useEffect(() => {
		if (!open) return;
		setQ("");
		requestAnimationFrame(() => inputRef.current?.focus());
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			// Claim the key — see lib/escape-stop: unclaimed Escape belongs to
			// the window-level interrupt-turn binding.
			e.preventDefault();
			setOpen(false);
		};
		const onPointerDown = (e: PointerEvent): void => {
			const target = e.target as Node;
			const panel = panelRef.current;
			if (!panel || panel.contains(target)) return;
			if (toggleRef.current?.contains(target)) return;
			setOpen(false);
		};
		window.addEventListener("keydown", onKey);
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKey);
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open]);

	const jumpById = (id: string): void => {
		const entry = entryById.get(id);
		// 切换节点优先(对齐 /tree):onNavigateTo 存在时行点击切换 leaf 而非
		// 仅滚动;缺省回退纯滚动跳转。
		if (entry && onNavigateTo) onNavigateTo(entry);
		else onJump(id);
		setOpen(false);
	};

	return (
		<>
			<button
				type="button"
				ref={toggleRef}
				className="gui-mtree-toggle"
				title={t("general.messageTree")}
				aria-label={t("general.messageTree")}
				aria-expanded={open}
				onClick={() => setOpen(v => !v)}
			>
				<Icon name="node-tree" className="h-4 w-4" />
			</button>
			{/* Always mounted so the enter/exit transitions play both ways;
			 * the open class drives them (visibility+pointer-events gate
			 * interaction and the a11y tree while closed). */}
			<div
				className={`gui-mtree-panel${open ? " gui-mtree-panel--open" : ""}`}
				ref={panelRef}
				role="dialog"
				aria-label={t("general.messageTree")}
				aria-hidden={!open}
			>
				<div className="gui-mtree-search">
					<Icon name="search" className="h-3.5 w-3.5 flex-shrink-0" />
					<input
						ref={inputRef}
						value={q}
						onChange={e => setQ(e.target.value)}
						placeholder={t("general.searchMessages2")}
					/>
					<button
						type="button"
						className="gui-mtree-close"
						aria-label={t("settings.close")}
						onClick={() => setOpen(false)}
					>
						<Icon name="close" className="h-3 w-3" />
					</button>
				</div>
				{/* TUI treeFilterMode 同款过滤(tuiOnly 设置 GUI 本地不读,默认 default) */}
				<div className="gui-mtree-filters" role="group" aria-label={t("general.messageTreeFilter")}>
					{(["default", "no-tools", "user-only", "labeled-only", "all"] as const).map(mode => (
						<button
							key={mode}
							type="button"
							className={`gui-mtree-filter${filterMode === mode ? " gui-mtree-filter--active" : ""}`}
							onClick={() => setFilterMode(mode)}
						>
							{mode}
						</button>
					))}
				</div>
				<div className="gui-mtree-scroll">
					{rows.length === 0 ? (
						<div className="gui-mtree-empty">{t("tools.noMatches")}</div>
					) : (
						rows.map(row => {
							const g = gutterGeom.byId.get(row.node.id);
							const onPath = currentIds.has(row.node.id);
							return (
								<TreeNodeRow
									key={row.node.id}
									node={row.node}
									depth={row.depth}
									isLeaf={false}
									onPath={onPath}
									childCount={0}
									isCollapsed={false}
									onToggleCollapse={() => {}}
									onJump={jumpById}
									onBranchTo={
										onRevertTo
											? id => {
													const entry = entryById.get(id);
													if (entry) onRevertTo(entry);
												}
											: undefined
									}
									branchActionLabel={t("general.revertMessage")}
									onSwitchTo={
										onSwitchTo
											? id => {
													const entry = entryById.get(id);
													if (entry) onSwitchTo(entry);
												}
											: undefined
									}
									onForkAt={
										onFork
											? id => {
													const entry = entryById.get(id);
													if (!entry) return;
													const isUser = treeKindOf(entry) === "user";
													onFork(entry, isUser ? rawUserText(entry) : undefined, !isUser);
												}
											: undefined
									}
									gutter={
										g ? (
											<TreeGutter
												width={gutterGeom.width}
												lane={g.lane}
												parentLane={g.parentLane}
												ancestorLanes={g.ancestorLanes}
												hasChild={g.hasChild}
												onPath={onPath}
												isLeaf={false}
											/>
										) : undefined
									}
								/>
							);
						})
					)}
				</div>
			</div>
		</>
	);
}
