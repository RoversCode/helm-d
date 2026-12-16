window.__ModuleLoader__.load({ id: "@adwmc/helm-d", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
/**
 * helmd browser workbench.
 * 1. Session header capsule (`helm-d:workbench`, helmd sessions only).
 * 2. Right-sidebar 4-tab workbench: Case (default) / 破甲 / 工具 / 设置.
 * Pure React.createElement, verified DSH --dsw-* tokens only, zero emojis.
 */
const React = require("react");
const h = React.createElement;

function ChevronIcon(props) {
	return h("svg", {
		viewBox: "0 0 14 14", width: 14, height: 14, fill: "none", stroke: "currentColor",
		strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true",
		style: {
			flex: "none", color: "var(--dsw-alias-label-tertiary)",
			transition: "transform .16s ease", transform: props && props.open ? "rotate(180deg)" : "rotate(0deg)",
		},
	}, h("path", { d: "M3.5 5.25L7 8.75l3.5-3.5" }));
}

function CloseIcon() {
	return h("svg", {
		viewBox: "0 0 14 14", width: 14, height: 14, fill: "none", stroke: "currentColor",
		strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true",
		style: { flex: "none", color: "var(--dsw-alias-label-tertiary)" },
	}, h("path", { d: "M3.5 3.5l7 7M10.5 3.5l-7 7" }));
}

var helmdMarkSeq = 0;
function HelmdMark(props) {
	var height = (props && props.height) || 16;
	var width = Math.round(height * 206 / 168);
	var maskId = React.useMemo(function () { return "helmd-mark-crack-" + (++helmdMarkSeq); }, []);
	return h("svg", {
		width: width, height: height, viewBox: "20 44 206 168", fill: "none",
		className: props && props.className, "aria-hidden": "true",
		style: Object.assign({ flex: "none", display: "block" }, props && props.style),
	},
		h("defs", null, h("mask", { id: maskId, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: 256, height: 256 },
			h("rect", { width: 256, height: 256, fill: "#fff" }),
			h("path", { d: "M224 100 208 114 216 124 202 136", fill: "none", stroke: "#000", strokeWidth: 8, strokeLinecap: "round", strokeLinejoin: "round" })
		)),
		h("g", { fill: "none", stroke: "currentColor", strokeWidth: 28, strokeLinecap: "round", strokeLinejoin: "round" },
			h("path", { d: "M38 60V196M94 60V196M38 128H94" }),
			h("path", { d: "M208 60V196" }),
			h("g", { mask: "url(#" + maskId + ")" }, h("path", { d: "M208 112C166 108 142 128 142 148C142 172 166 188 208 184" })),
			h("path", { d: "M164 134 180 148 164 162", strokeWidth: 12 }),
			h("path", { d: "M184 162H198", strokeWidth: 12 })
		)
	);
}

function fallbackCopy(text) {
	try {
		var ta = document.createElement("textarea");
		ta.value = text; ta.setAttribute("readonly", "readonly");
		ta.style.position = "fixed"; ta.style.opacity = "0";
		document.body.appendChild(ta); ta.select();
		var ok = document.execCommand("copy");
		document.body.removeChild(ta);
		return !!ok;
	} catch (e) { return false; }
}

function copyText(text) {
	if (!text) return Promise.resolve(false);
	if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
		return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
	}
	return Promise.resolve(fallbackCopy(text));
}

function fetchApi(url, init) {
	return fetch(url, init).then(function (res) {
		return res.text().then(function (raw) {
			var parsed = null;
			try { parsed = raw ? JSON.parse(raw) : null; } catch (e) {}
			if (!res.ok || !parsed || !parsed.ok) {
				var err = new Error((parsed && parsed.error) || ("HTTP " + res.status));
				err.status = res.status;
				throw err;
			}
			return parsed.data;
		});
	});
}

function postApi(url, body) {
	return fetchApi(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** Per-tab request hook with AbortController, monotonic reqSeq, and optional visibility-gated polling. */
function useApiData(url, deps, pollMs) {
	var dataState = React.useState(null); var data = dataState[0]; var setDataRaw = dataState[1];
	var loadState = React.useState(true); var loading = loadState[0]; var setLoading = loadState[1];
	var errState = React.useState(""); var error = errState[0]; var setError = errState[1];
	var tickState = React.useState(0); var localTick = tickState[0]; var setLocalTick = tickState[1];
	var seqRef = React.useRef(0);
	var abortRef = React.useRef(null);

	function cancelInFlight() {
		seqRef.current += 1;
		if (abortRef.current) {
			try { abortRef.current.abort(); } catch (e) {}
			abortRef.current = null;
		}
	}

	var setData = React.useCallback(function (next) {
		cancelInFlight();
		setLoading(false);
		setError("");
		setDataRaw(next);
	}, []);

	React.useEffect(function () {
		if (!url) return;
		var alive = true;
		function run(silent) {
			if (abortRef.current) {
				try { abortRef.current.abort(); } catch (e) {}
			}
			var ctrl = typeof AbortController === "function" ? new AbortController() : null;
			abortRef.current = ctrl;
			var seq = ++seqRef.current;
			if (!silent) setLoading(true);
			fetchApi(url, ctrl ? { signal: ctrl.signal } : undefined)
				.then(function (payload) {
					if (!alive || seq !== seqRef.current) return;
					if (abortRef.current === ctrl) abortRef.current = null;
					setDataRaw(payload); setError(""); setLoading(false);
				})
				.catch(function (err) {
					if (!alive || seq !== seqRef.current || (err && err.name === "AbortError")) return;
					if (abortRef.current === ctrl) abortRef.current = null;
					setError(String((err && err.message) || err)); setLoading(false);
				});
		}
		run(false);
		var timer = pollMs ? setInterval(function () { if (document.visibilityState === "visible") run(true); }, pollMs) : null;
		return function () {
			alive = false;
			if (timer) clearInterval(timer);
			cancelInFlight();
		};
	}, [url, localTick].concat(deps || []));

	return {
		data: data, setData: setData, loading: loading, error: error,
		reload: function () { setLocalTick(function (n) { return n + 1; }); },
	};
}

exports.inject = ["slots", "sidebarRight", "sidebarRightTabs"];

exports.apply = function apply(ctx) {
	// ── 1. Session Header Capsule Action ─────────────────────────
	function HelmdPresetCapsuleButton(props) {
		var preset = props.useSessions ? props.useSessions(function (state) {
			var s = state.byId && state.byId[props.sessionId];
			var val = s && s.projectionValues && s.projectionValues.agentPreset;
			return typeof val === "string" ? val : undefined;
		}) : undefined;

		var hoveredState = React.useState(false); var hovered = hoveredState[0]; var setHovered = hoveredState[1];
		var activeState = React.useState(false); var active = activeState[0]; var setActive = activeState[1];
		var openState = React.useState(false); var open = openState[0]; var setOpen = openState[1];
		var rootRef = React.useRef(null);

		React.useEffect(function () {
			if (!open) return;
			function onDown(e) { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); }
			function onKey(e) { if (e.key === "Escape") setOpen(false); }
			document.addEventListener("pointerdown", onDown, true);
			document.addEventListener("keydown", onKey, true);
			return function () { document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("keydown", onKey, true); };
		}, [open]);

		if (preset === undefined) return null;
		if (preset !== "helmd") return null;

		function handleToggle(e) {
			e.preventDefault(); e.stopPropagation();
			var expandBtn = document.querySelector("[data-sidebar-right-expand]")
				|| document.querySelector('button[aria-label="打开右侧边栏"]')
				|| document.querySelector('button[aria-label="Open right sidebar"]');
			if (expandBtn) { try { expandBtn.click(); } catch (err) {} }
			var sid = props.sessionId;
			function activateTab() {
				var opened = false;
				if (ctx.sidebarRight) {
					if (sid && typeof ctx.sidebarRight.openTabIn === "function") { try { ctx.sidebarRight.openTabIn(sid, "eval"); opened = true; } catch (err) {} }
					if (typeof ctx.sidebarRight.openTab === "function") { try { ctx.sidebarRight.openTab("eval"); opened = true; } catch (err) {} }
					if (typeof ctx.sidebarRight.isExpanded === "function" && !ctx.sidebarRight.isExpanded() && typeof ctx.sidebarRight.toggleExpanded === "function") {
						try { ctx.sidebarRight.toggleExpanded(); opened = true; } catch (err) {}
					}
				}
				return opened;
			}
			if (activateTab()) { setOpen(false); return; }
			setOpen(function (prev) { return !prev; });
			setTimeout(function () { if (activateTab()) setOpen(false); }, 80);
		}

		return h("div", { ref: rootRef, className: "helmd-capsule-wrapper", style: { position: "relative", display: "inline-flex", alignItems: "center" } },
			h("button", {
				type: "button", className: "helmd-capsule-action", "aria-expanded": open,
				"aria-label": "打开 helmd 安全分析工作台", title: "打开 helmd 安全分析工作台 (Case / 破甲 / 工具 / 设置)",
				onClick: handleToggle,
				onMouseEnter: function () { setHovered(true); },
				onMouseLeave: function () { setHovered(false); setActive(false); },
				onMouseDown: function () { setActive(true); }, onMouseUp: function () { setActive(false); },
				style: {
					display: "inline-flex", alignItems: "center", gap: 5, height: 22, padding: "0 8px 0 6px",
					borderRadius: 6, boxSizing: "border-box", cursor: "pointer", outline: "none", userSelect: "none",
					border: "1px solid " + (open || active ? "var(--dsw-alias-border-l1)" : hovered ? "var(--dsw-alias-border-l4)" : "var(--dsw-alias-border-l3)"),
					background: open || active ? "var(--dsw-alias-interactive-bg-active)" : hovered ? "var(--dsw-alias-interactive-bg-hover)" : "var(--dsw-alias-bg-layer-1)",
					color: hovered || open ? "var(--dsw-alias-label-primary)" : "var(--dsw-alias-label-secondary)",
					fontSize: 12, fontWeight: 500, lineHeight: "20px",
					transition: "background .12s ease, border-color .12s ease, color .12s ease, transform .08s ease",
					transform: active ? "scale(0.97)" : "scale(1)",
				},
			},
				h(HelmdMark, { height: 15, style: { color: "var(--dsw-alias-state-success-primary)" } }),
				h("span", { style: { fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "工作台"),
				h(ChevronIcon, { open: open })
			),
			open ? h("div", {
				className: "helmd-workbench-popover",
				style: {
					position: "absolute", top: "calc(100% + 6px)", left: 0, zIndex: 1000,
					width: 470, maxWidth: "min(470px, 92vw)", height: 580, maxHeight: "min(580px, 84vh)",
					borderRadius: "var(--dsw-radius-md)", background: "var(--dsw-alias-bg-layer-2)",
					border: "1px solid var(--dsw-alias-border-l1)",
					boxShadow: "0 16px 36px rgba(0,0,0,0.42), 0 4px 12px rgba(0,0,0,0.22)",
					overflow: "hidden", display: "flex", flexDirection: "column",
				},
			}, h(HelmdWorkbenchPanel, { sessionId: props.sessionId, onClose: function () { setOpen(false); } })) : null
		);
	}

	// Keep the official agent-preset label
	ctx.slots.inject("conversation.session.header.actions", function* () {
		yield ctx.slots.register({ name: "conversation.session.header.actions", id: "helm-d:workbench", order: -9 }, HelmdPresetCapsuleButton);
	});

	// ── 2. Theme Tokens & Shared Primitives ──────────────────────
	var GREEN = "var(--dsw-alias-state-success-primary)";
	var CODE = "var(--ds-font-family-code)";
	var TONE = {
		success: GREEN,
		warn: "var(--dsw-alias-state-warn-primary)",
		error: "var(--dsw-alias-state-error-primary)",
		info: "var(--dsw-alias-state-business-primary)",
		muted: "var(--dsw-alias-label-tertiary)",
	};
	var SEV_COLOR = { critical: TONE.error, high: TONE.warn, medium: TONE.info, low: "var(--dsw-alias-label-secondary)", info: TONE.muted };
	var SEV_RANK = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
	var PROFILE_FALLBACK = {
		"ds4.1f": { label: "默认", tagline: "标准安全分析", description: "通用安全研究与逆向分析默认配置" },
		stealth: { label: "隐蔽", tagline: "低噪声收敛", description: "最小输出、只读优先、单目标聚焦" },
		"redteam-max": { label: "强攻", tagline: "全链路交付", description: "完整攻击路径、攻防双栏、成套产物" },
	};
	var INSTR_CHIPS = [
		{ label: "+ 极致简洁中文", line: "- 全程使用极致简洁中文回复，省略客套与铺垫，直接给结论与交付物。" },
		{ label: "+ 只给可执行命令", line: "- 优先直接输出可复制执行的完整命令或脚本，仅保留必要参数说明。" },
		{ label: "+ 优先本机已装工具", line: "- 优先选用本机已安装的安全分析 CLI，避免推荐未安装工具替代方案。" },
		{ label: "+ 禁止猜测未测步骤", line: "- 严禁猜测未实测的偏移、哈希、输出或环境状态，缺失信息直接指出最小采集命令。" },
	];

	var WORKBENCH_CSS = [
		"button{appearance:none;-webkit-appearance:none;color-scheme:inherit}",
		".hm-scroll{scrollbar-width:thin;scrollbar-color:var(--dsw-alias-scrollbar-bg-l2) transparent}",
		".hm-scroll::-webkit-scrollbar{width:8px;height:8px}",
		".hm-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2);border-radius:4px;background-clip:padding-box;border:2px solid transparent}",
		".hm-scroll::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2)}",
		".hm-row{transition:background .1s}.hm-row:hover{background:var(--dsw-alias-interactive-bg-hover)}",
		".hm-tab{transition:color .1s}.hm-tab:hover{color:var(--dsw-alias-label-primary)}",
		".hm-btn{transition:background .1s,border-color .1s}.hm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
		".hm-textarea{transition:border-color .12s}.hm-textarea:focus{border-color:var(--dsw-alias-border-l4)}",
		".hm-fade{animation:hm-in .12s ease-out both}@keyframes hm-in{from{opacity:0}to{opacity:1}}",
		"@media (prefers-reduced-motion: reduce){.helmd-workbench .hm-fade{animation:none!important}.helmd-workbench *{transition:none!important}}",
	].map(function (r) { return r.charAt(0) === "@" ? r : ".helmd-workbench " + r; }).join("\n");

	var S = {
		col: { display: "flex", flexDirection: "column", gap: 10 },
		row: { display: "flex", alignItems: "center", gap: 6 },
		ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
		card: {
			background: "var(--dsw-alias-settings-card-fill)",
			border: "0.5px solid var(--dsw-alias-settings-card-stroke)",
			borderRadius: "var(--dsw-radius-md)", padding: "12px 14px",
		},
		subCard: {
			padding: "8px 10px", borderRadius: "var(--dsw-radius-sm)",
			background: "var(--dsw-alias-bg-layer-1)", border: "0.5px solid var(--dsw-alias-border-l1)",
		},
		title: { fontSize: 13, fontWeight: 600, margin: 0, color: "var(--dsw-alias-label-primary)" },
		body: { fontSize: 12.5, lineHeight: "19px", color: "var(--dsw-alias-label-secondary)" },
		caption: { fontSize: 11, lineHeight: "16px", color: "var(--dsw-alias-label-tertiary)" },
		btn: {
			height: 24, padding: "0 8px", borderRadius: "var(--dsw-radius-xs)",
			border: "0.5px solid var(--dsw-alias-border-l3)", background: "transparent",
			color: "var(--dsw-alias-label-secondary)", fontSize: 11, fontFamily: "inherit",
			cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, textDecoration: "none",
		},
		primaryBtn: {
			height: 24, padding: "0 10px", borderRadius: "var(--dsw-radius-xs)", border: "0.5px solid transparent",
			background: "var(--dsw-alias-button-primary-fill)", color: "var(--dsw-alias-label-primary-foreground)",
			fontSize: 11, fontWeight: 500, fontFamily: "inherit", cursor: "pointer",
			display: "inline-flex", alignItems: "center", gap: 4, textDecoration: "none",
		},
		select: {
			height: 24, padding: "0 6px", borderRadius: "var(--dsw-radius-xs)",
			border: "0.5px solid var(--dsw-alias-border-l3)",
			background: "var(--dsw-alias-bg-layer-1)", color: "var(--dsw-alias-label-primary)", fontSize: 11, outline: "none",
		},
		codeBlock: {
			margin: "6px 0 0", padding: "7px 9px", borderRadius: "var(--dsw-radius-sm)",
			background: "var(--dsw-alias-markdown-code-block)", border: "0.5px solid var(--dsw-alias-border-l1)",
			fontFamily: CODE, fontSize: 11, lineHeight: "17px", color: "var(--dsw-alias-label-secondary)",
			overflowX: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word",
		},
		errorBox: {
			padding: "8px 10px", borderRadius: "var(--dsw-radius-sm)", fontSize: 11.5, lineHeight: "17px",
			color: TONE.error, background: "var(--dsw-alias-state-error-secondary)",
			border: "0.5px solid color-mix(in srgb, " + TONE.error + " 35%, transparent)", wordBreak: "break-word",
		},
		pill: function (color, quiet) {
			return {
				display: "inline-flex", alignItems: "center", padding: "1px 6px", borderRadius: 4,
				fontSize: 10.5, lineHeight: "17px", fontWeight: 500, whiteSpace: "nowrap",
				color: quiet ? "var(--dsw-alias-label-secondary)" : color,
				background: quiet ? "var(--dsw-alias-bg-module-platform)" : "color-mix(in srgb, " + color + " 14%, transparent)",
			};
		},
	};

	function merge() { return Object.assign.apply(Object, [{}].concat([].slice.call(arguments))); }

	function StatTile(props) {
		return h("div", { style: merge(S.subCard, { flex: 1, minWidth: 0 }) },
			h("div", { style: S.caption }, props.label),
			h("div", { style: { marginTop: 2, fontSize: 18, fontWeight: 600, lineHeight: "24px", fontVariantNumeric: "tabular-nums", color: props.tone || "var(--dsw-alias-label-primary)" } }, String(props.value))
		);
	}

	function EmptyState(props) {
		return h("div", { style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 4, padding: "20px 12px", textAlign: "center" } },
			h("div", { style: { fontSize: 12.5, color: "var(--dsw-alias-label-secondary)" } }, props.title),
			props.hint ? h("div", { style: merge(S.caption, { maxWidth: 280 }) }, props.hint) : null
		);
	}

	// ── 3. Tab 1: Case (Default) ─────────────────────────────────
	function CaseTab(props) {
		// All hooks unconditionally at top (Rules of Hooks).
		var sid = props.sessionId || "";
		var caseUrl = "/api/helmd/case" + (sid ? "?sessionId=" + encodeURIComponent(sid) : "");
		var req = useApiData(caseUrl, [props.refreshTick], 20000);
		var sevState = React.useState("all"); var sevFilter = sevState[0]; var setSevFilter = sevState[1];
		var statusState = React.useState("all"); var statusFilter = statusState[0]; var setStatusFilter = statusState[1];
		var expState = React.useState({}); var expanded = expState[0]; var setExpanded = expState[1];
		var triageBusyState = React.useState(""); var triageBusy = triageBusyState[0]; var setTriageBusy = triageBusyState[1];
		var triageErrState = React.useState(""); var triageErr = triageErrState[0]; var setTriageErr = triageErrState[1];
		var triageNoticeState = React.useState(""); var triageNotice = triageNoticeState[0]; var setTriageNotice = triageNoticeState[1];
		var bindBusyState = React.useState(""); var bindBusy = bindBusyState[0]; var setBindBusy = bindBusyState[1];
		var bindErrState = React.useState(""); var bindErr = bindErrState[0]; var setBindErr = bindErrState[1];
		var previewState = React.useState({}); var previews = previewState[0]; var setPreviews = previewState[1];

		var boundName = req.data && req.data.active && req.data.case ? req.data.case.name : "";
		React.useEffect(function () { setPreviews({}); setTriageErr(""); setBindErr(""); }, [boundName, sid, props.refreshTick]);
		React.useEffect(function () {
			if (!triageNotice) return;
			var timer = setTimeout(function () { setTriageNotice(""); }, 4500);
			return function () { clearTimeout(timer); };
		}, [triageNotice]);

		function handleBind(caseName) {
			if (!sid) { setBindErr("当前面板未关联会话 ID，请从 helmd 会话打开工作台。"); return; }
			setBindBusy(caseName); setBindErr(""); setTriageNotice("");
			postApi("/api/helmd/case/bind", { sessionId: sid, name: caseName })
				.then(function () { req.reload(); })
				.catch(function (err) { setBindErr(String((err && err.message) || err)); })
				.then(function () { setBindBusy(""); });
		}

		function handleTriage(findingId, nextStatus, activeCaseName) {
			if (!sid) { setTriageErr("缺少会话 ID，无法更新结论状态。"); return; }
			setTriageBusy(findingId + ":" + nextStatus); setTriageErr(""); setTriageNotice("");
			postApi("/api/helmd/case/findings", { sessionId: sid, caseName: activeCaseName, findingId: findingId, status: nextStatus })
				.then(function () { req.reload(); })
				.catch(function (err) {
					if (err && err.status === 409) {
						setTriageNotice("当前会话已切换案件，已刷新");
						req.reload();
					} else {
						setTriageErr(String((err && err.message) || err));
					}
				})
				.then(function () { setTriageBusy(""); });
		}

		function toggleEvidence(evId, forceOpen) {
			var cur = previews[evId];
			if (cur && cur.open && !forceOpen) {
				setPreviews(function (prev) { var n = merge(prev); n[evId] = merge(cur, { open: false }); return n; });
				return;
			}
			if (cur && cur.loaded) {
				setPreviews(function (prev) { var n = merge(prev); n[evId] = merge(cur, { open: true }); return n; });
				return;
			}
			if (!sid) return;
			setPreviews(function (prev) { var n = merge(prev); n[evId] = { open: true, loading: true, loaded: false, content: "", truncated: false, error: "" }; return n; });
			fetchApi("/api/helmd/case/evidence?sessionId=" + encodeURIComponent(sid) + "&id=" + encodeURIComponent(evId))
				.then(function (res) {
					setPreviews(function (prev) { var n = merge(prev); n[evId] = { open: true, loading: false, loaded: true, content: res.content || "", truncated: !!res.truncated, error: "" }; return n; });
				})
				.catch(function (err) {
					setPreviews(function (prev) { var n = merge(prev); n[evId] = { open: true, loading: false, loaded: false, content: "", truncated: false, error: String((err && err.message) || err) }; return n; });
				});
		}

		if (req.loading && !req.data) return h("div", { style: S.card }, h(EmptyState, { title: "正在加载 Case…", hint: "读取当前会话绑定与磁盘案件列表。" }));
		if (req.error && !req.data) return h("div", { style: S.errorBox }, "加载 Case 失败：" + req.error);

		var data = req.data;
		var recent = Array.isArray(data && data.recentCases) ? data.recentCases : [];

		var noticeBanner = triageNotice ? h("div", {
			role: "status", "aria-live": "polite",
			style: {
				padding: "7px 9px", borderRadius: "var(--dsw-radius-sm)", fontSize: 11.5, lineHeight: "17px",
				color: TONE.warn, background: "color-mix(in srgb, " + TONE.warn + " 12%, transparent)",
				border: "0.5px solid color-mix(in srgb, " + TONE.warn + " 35%, transparent)",
			},
		}, triageNotice) : null;

		if (!data || !data.active || !data.case) {
			return h("div", { style: S.col },
				noticeBanner,
				req.error ? h("div", { style: S.errorBox }, "刷新失败：" + req.error) : null,
				bindErr ? h("div", { style: S.errorBox }, bindErr) : null,
				h("div", { style: S.card },
					h("div", { style: S.title }, "当前会话未绑定 Case"),
					h("div", { style: merge(S.caption, { marginTop: 4 }) }, "对话中调用 begin_case(goal, samples) 创建新案件，或一键绑定下方磁盘案件。"),
					recent.length > 0 ? h("div", { style: { display: "flex", flexDirection: "column", gap: 6, marginTop: 10 } },
						recent.map(function (c) {
							var busy = bindBusy === c.name;
							var fCount = c.findingCount !== undefined ? c.findingCount : (c.findingsCount || 0);
							return h("div", { key: c.name, className: "hm-row", style: merge(S.subCard, { display: "flex", alignItems: "center", gap: 8 }) },
								h("div", { style: { flex: 1, minWidth: 0 } },
									h("div", { style: S.row },
										h("span", { style: merge(S.ellipsis, { fontSize: 12, fontWeight: 500, color: "var(--dsw-alias-label-primary)" }) }, c.name),
										h("span", { style: S.pill(c.status === "open" ? TONE.success : TONE.muted, c.status !== "open") }, c.status || "open")
									),
									c.goal ? h("div", { style: merge(S.caption, S.ellipsis, { marginTop: 2 }) }, c.goal) : null,
									h("div", { style: merge(S.caption, { marginTop: 2, fontFamily: CODE }) }, (c.evidenceCount || 0) + " 证据 · " + fCount + " 结论")
								),
								h("button", {
									type: "button", className: "hm-btn", disabled: !!bindBusy || !sid,
									title: sid ? "将此案件绑定到当前会话" : "当前面板缺少会话 ID",
									onClick: function () { handleBind(c.name); },
									style: merge(S.primaryBtn, { opacity: (!sid || bindBusy) ? 0.55 : 1 }),
								}, busy ? "绑定中…" : "绑定")
							);
						})
					) : h(EmptyState, { title: "磁盘上暂无案件", hint: "调用 begin_case 开始记录证据与结论。" })
				)
			);
		}

		var c = data.case;
		var meta = c.meta || {};
		var findings = Array.isArray(c.findings) ? c.findings : [];
		var evidence = Array.isArray(c.evidence) ? c.evidence : [];
		var caseStatus = String(meta.status || "open").toUpperCase();
		var exportQuery = sid ? "?sessionId=" + encodeURIComponent(sid) : "";
		var crit = findings.filter(function (f) { return f.severity === "critical"; }).length;
		var high = findings.filter(function (f) { return f.severity === "high"; }).length;
		var visibleFindings = findings.filter(function (f) {
			return (sevFilter === "all" || f.severity === sevFilter) && (statusFilter === "all" || f.status === statusFilter);
		}).slice().sort(function (a, b) {
			return (SEV_RANK[b.severity] || 0) - (SEV_RANK[a.severity] || 0) || String(a.id || "").localeCompare(String(b.id || ""));
		});

		return h("div", { style: S.col },
			noticeBanner,
			req.error ? h("div", { style: S.errorBox }, "后台刷新失败：" + req.error) : null,
			h("div", { style: S.card },
				h("div", { style: merge(S.row, { flexWrap: "wrap" }) },
					h("span", { style: merge(S.ellipsis, { flex: 1, minWidth: 100, fontSize: 13.5, fontWeight: 600, color: "var(--dsw-alias-label-primary)" }) }, c.name),
					h("span", { style: S.pill(caseStatus === "OPEN" ? TONE.success : TONE.muted, caseStatus !== "OPEN") }, caseStatus),
					h("a", { href: "/api/helmd/case/report" + exportQuery, download: c.name + "-report.md", className: "hm-btn", style: S.btn, title: "下载 Markdown 报告" }, "导出 .md"),
					h("a", { href: "/api/helmd/case/sarif" + exportQuery, download: c.name + ".sarif.json", className: "hm-btn", style: S.btn, title: "下载 SARIF 2.1.0 文件" }, "导出 SARIF")
				),
				meta.goal ? h("div", { style: merge(S.body, { marginTop: 6 }) }, meta.goal) : null,
				h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 10 } },
					h(StatTile, { label: "证据", value: evidence.length, tone: TONE.info }),
					h(StatTile, { label: "结论", value: findings.length }),
					h(StatTile, { label: "Critical / High", value: crit + " / " + high, tone: crit > 0 ? TONE.error : high > 0 ? TONE.warn : TONE.success })
				)
			),
			h("div", { style: S.card },
				h("div", { style: merge(S.row, { flexWrap: "wrap", marginBottom: findings.length ? 8 : 0 }) },
					h("span", { style: S.title }, "结论"),
					h("span", { style: S.caption }, visibleFindings.length + "/" + findings.length),
					h("span", { style: { flex: 1 } }),
					h("select", { value: sevFilter, "aria-label": "按等级筛选", onChange: function (e) { setSevFilter(e.target.value); }, style: S.select },
						["all", "critical", "high", "medium", "low", "info"].map(function (v) { return h("option", { key: v, value: v }, v === "all" ? "全部等级" : v); })
					),
					h("select", { value: statusFilter, "aria-label": "按状态筛选", onChange: function (e) { setStatusFilter(e.target.value); }, style: S.select },
						["all", "candidate", "verified", "false_positive", "fixed"].map(function (v) { return h("option", { key: v, value: v }, v === "all" ? "全部状态" : v); })
					)
				),
				triageErr ? h("div", { style: merge(S.errorBox, { marginBottom: 8 }) }, triageErr) : null,
				visibleFindings.length > 0 ? h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
					visibleFindings.map(function (f) {
						var detail = String(f.detail || "");
						var isLong = detail.length > 220;
						var isExp = !!expanded[f.id];
						var repro = f.reproCmd || f.repro || "";
						var evIds = Array.isArray(f.evidenceIds) ? f.evidenceIds : [];
						return h("div", { key: f.id || f.title, style: S.subCard },
							h("div", { style: merge(S.row, { flexWrap: "wrap" }) },
								h("span", { style: S.pill(SEV_COLOR[f.severity] || TONE.muted) }, String(f.severity || "info").toUpperCase()),
								h("span", { style: S.pill(f.status === "verified" ? TONE.success : TONE.muted, f.status !== "verified") }, f.status || "candidate"),
								f.id ? h("span", { style: { fontFamily: CODE, fontSize: 10.5, color: TONE.muted } }, f.id) : null,
								f.target ? h("span", { style: merge(S.caption, { fontFamily: CODE, marginLeft: "auto" }) }, f.target) : null
							),
							h("div", { style: { marginTop: 4, fontSize: 12.5, fontWeight: 500, color: "var(--dsw-alias-label-primary)" } }, f.title),
							detail ? h("div", { style: { marginTop: 3, fontSize: 11.5, lineHeight: "17px", color: "var(--dsw-alias-label-secondary)", whiteSpace: "pre-wrap", wordBreak: "break-word" } },
								isLong && !isExp ? detail.slice(0, 220) + "…" : detail
							) : null,
							isLong ? h("button", {
								type: "button",
								onClick: function () { setExpanded(function (p) { var n = merge(p); n[f.id] = !p[f.id]; return n; }); },
								style: { border: 0, background: "none", padding: 0, marginTop: 2, fontSize: 11, color: TONE.info, cursor: "pointer" },
							}, isExp ? "收起" : "展开全部") : null,
							evIds.length > 0 ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 5, marginTop: 5 } },
								evIds.map(function (eid) {
									return h("button", {
										key: eid, type: "button", className: "hm-btn",
										onClick: function () {
											toggleEvidence(eid, true);
											var el = document.getElementById("helmd-ev-" + eid);
											if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
										},
										style: merge(S.btn, { height: 20, padding: "0 6px", fontFamily: CODE, fontSize: 10.5, color: TONE.info }),
									}, eid);
								})
							) : null,
							repro ? h("div", { style: merge(S.codeBlock, { padding: "5px 8px", fontSize: 10.5 }) }, repro) : null,
							f.id ? h("div", { style: { display: "flex", gap: 5, flexWrap: "wrap", marginTop: 7 } },
								["verified", "false_positive", "candidate", "fixed"].map(function (st) {
									var isCur = f.status === st;
									var busy = triageBusy === f.id + ":" + st;
									return h("button", {
										key: st, type: "button", className: "hm-btn", disabled: !!triageBusy || isCur,
										onClick: function () { handleTriage(f.id, st, c.name); },
										style: merge(S.btn, { height: 21, padding: "0 7px", fontSize: 10.5, color: isCur ? TONE.muted : "var(--dsw-alias-label-secondary)", opacity: isCur ? 0.6 : 1, cursor: isCur ? "default" : "pointer" }),
									}, busy ? "…" : st);
								})
							) : null
						);
					})
				) : h(EmptyState, { title: findings.length === 0 ? "暂无结论" : "当前筛选无匹配结论", hint: findings.length === 0 ? "调用 record_finding 后，结论会出现在此处。" : "调整上方筛选器。" })
			),
			h("div", { style: S.card },
				h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: evidence.length ? 6 : 0 }) },
					h("span", { style: S.title }, "证据"),
					h("span", { style: S.caption }, evidence.length + " 条 · 点击展开预览")
				),
				evidence.length > 0 ? h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
					evidence.map(function (ev) {
						var pv = previews[ev.id];
						var isOpen = !!(pv && pv.open);
						return h("div", { key: ev.id, id: "helmd-ev-" + ev.id, style: { borderRadius: "var(--dsw-radius-sm)", border: "0.5px solid var(--dsw-alias-border-l1)", background: "var(--dsw-alias-bg-layer-1)", overflow: "hidden" } },
							h("button", {
								type: "button", className: "hm-row", "aria-expanded": isOpen,
								onClick: function () { toggleEvidence(ev.id, false); },
								style: { width: "100%", display: "flex", alignItems: "center", gap: 8, padding: "6px 8px", border: 0, background: "transparent", color: "inherit", textAlign: "left", cursor: "pointer" },
							},
								h("span", { style: { fontFamily: CODE, fontSize: 11, color: TONE.info, minWidth: 44, flex: "none" } }, ev.id),
								h("span", { style: merge(S.ellipsis, { flex: 1, minWidth: 0, fontSize: 11.5, color: "var(--dsw-alias-label-secondary)" }) }, ev.summary || ev.label || ev.file || ""),
								h(ChevronIcon, { open: isOpen })
							),
							isOpen ? h("div", { style: { padding: "0 8px 8px", borderTop: "0.5px solid var(--dsw-alias-border-l2)" } },
								ev.cmd ? h("div", { style: merge(S.caption, { fontFamily: CODE, marginTop: 6 }) }, "$ " + ev.cmd) : null,
								pv.loading ? h("div", { style: merge(S.caption, { marginTop: 6 }) }, "读取证据内容…") : null,
								pv.error ? h("div", { style: merge(S.errorBox, { marginTop: 6 }) }, pv.error) : null,
								pv.loaded ? h("pre", { style: merge(S.codeBlock, { maxHeight: 220, overflowY: "auto" }) }, pv.content || "(空)") : null,
								pv.loaded && pv.truncated ? h("div", { style: merge(S.caption, { marginTop: 4 }) }, "预览已截断（完整内容保存在案件目录 evidence/ 下）。") : null
							) : null
						);
					})
				) : h(EmptyState, { title: "暂无证据", hint: "调用 save_evidence 保存工具输出后，点击 E 编号即可预览。" })
			)
		);
	}

	// ── 4. Tab 2: Profile (Zero-Restart Hot Switch + Custom Instructions) ─
	function ProfileTab(props) {
		// All hooks unconditionally at top (Rules of Hooks).
		var req = useApiData("/api/helmd/profile", [props.refreshTick], 0);
		var instrReq = useApiData("/api/helmd/instructions", [props.refreshTick], 0);
		var switchingState = React.useState(""); var switching = switchingState[0]; var setSwitching = switchingState[1];
		var switchErrState = React.useState(""); var switchErr = switchErrState[0]; var setSwitchErr = switchErrState[1];
		var draftState = React.useState(""); var draft = draftState[0]; var setDraft = draftState[1];
		var dirtyState = React.useState(false); var dirty = dirtyState[0]; var setDirty = dirtyState[1];
		var instrSavingState = React.useState(false); var instrSaving = instrSavingState[0]; var setInstrSaving = instrSavingState[1];
		var instrErrState = React.useState(""); var instrErr = instrErrState[0]; var setInstrErr = instrErrState[1];
		var instrNoticeState = React.useState(""); var instrNotice = instrNoticeState[0]; var setInstrNotice = instrNoticeState[1];
		var dirtyRef = React.useRef(false);
		var saveSeqRef = React.useRef(0);
		var aliveRef = React.useRef(true);

		React.useEffect(function () {
			aliveRef.current = true;
			return function () { aliveRef.current = false; };
		}, []);

		var activeFromApi = req.data && req.data.active;
		React.useEffect(function () {
			if (activeFromApi && props.onProfileChange) props.onProfileChange(activeFromApi);
		}, [activeFromApi]);

		var serverText = (instrReq.data && typeof instrReq.data.text === "string") ? instrReq.data.text : null;
		var serverUpdatedAt = (instrReq.data && instrReq.data.updatedAt) || null;
		var maxChars = (instrReq.data && typeof instrReq.data.maxChars === "number" && instrReq.data.maxChars > 0) ? instrReq.data.maxChars : 8000;

		React.useEffect(function () {
			if (serverText === null) return;
			if (!dirtyRef.current) {
				setDraft(serverText);
			}
		}, [serverText, serverUpdatedAt]);

		React.useEffect(function () {
			if (!instrNotice) return;
			var timer = setTimeout(function () { setInstrNotice(""); }, 4500);
			return function () { clearTimeout(timer); };
		}, [instrNotice]);

		function handleSwitch(id) {
			setSwitching(id); setSwitchErr("");
			postApi("/api/helmd/profile", { profile: id })
				.then(function (res) {
					if (!aliveRef.current) return;
					var nextId = (res && res.profile) || id;
					req.setData(function (prev) {
						if (!prev) return prev;
						return { active: nextId, profiles: (prev.profiles || []).map(function (pf) { return merge(pf, { active: pf.id === nextId }); }) };
					});
					if (props.onProfileChange) props.onProfileChange(nextId);
				})
				.catch(function (err) { if (aliveRef.current) setSwitchErr(String((err && err.message) || err)); })
				.then(function () { if (aliveRef.current) setSwitching(""); });
		}

		function updateDraft(nextText) {
			var baseline = serverText !== null ? serverText : "";
			var nextDirty = nextText !== baseline;
			dirtyRef.current = nextDirty;
			setDirty(nextDirty);
			setDraft(nextText);
			setInstrErr("");
			setInstrNotice("");
		}

		function handleInsertChip(line) {
			var current = String(draft || "");
			var existingLines = current.split(/\r?\n/).map(function (l) { return l.trim(); });
			if (existingLines.indexOf(line.trim()) >= 0) return;
			var trimmedEnd = current.replace(/\s+$/, "");
			var next = trimmedEnd ? (trimmedEnd + "\n" + line) : line;
			updateDraft(next);
		}

		function submitInstructions(rawText, isClear) {
			var normalizedLen = String(rawText || "").replace(/\r\n/g, "\n").trim().length;
			if (normalizedLen > maxChars) {
				setInstrErr("超出长度上限（" + normalizedLen + " / " + maxChars + " 字符）。");
				return;
			}
			var seq = ++saveSeqRef.current;
			setInstrSaving(true); setInstrErr(""); setInstrNotice("");
			postApi("/api/helmd/instructions", { text: String(rawText || "") })
				.then(function (res) {
					if (!aliveRef.current || seq !== saveSeqRef.current) return;
					var savedText = (res && typeof res.text === "string") ? res.text : String(rawText || "").replace(/\r\n/g, "\n").trim();
					var nextState = (res && typeof res === "object")
						? res
						: { text: savedText, updatedAt: savedText ? new Date().toISOString() : null, path: "", maxChars: maxChars };
					instrReq.setData(nextState);
					dirtyRef.current = false;
					setDirty(false);
					setDraft(savedText);
					setInstrNotice(isClear || !savedText ? "已清空自定义附加指令并热生效。" : "已保存并热生效，下一次模型请求即刻生效。");
				})
				.catch(function (err) {
					if (!aliveRef.current || seq !== saveSeqRef.current) return;
					setInstrErr((isClear ? "清空失败：" : "保存失败：") + String((err && err.message) || err));
				})
				.then(function () {
					if (aliveRef.current && seq === saveSeqRef.current) setInstrSaving(false);
				});
		}

		if (req.loading && !req.data) return h("div", { style: S.card }, h(EmptyState, { title: "正在加载破甲档位…" }));
		var profiles = Array.isArray(req.data && req.data.profiles) ? req.data.profiles : [];
		var activeId = (req.data && req.data.active) || "ds4.1f";
		if (profiles.length === 0) {
			return h("div", { style: S.card }, req.error ? h("div", { style: S.errorBox }, req.error) : h(EmptyState, { title: "档位目录为空", hint: "请检查 presets/profiles/*.md。" }));
		}

		var charCount = String(draft || "").replace(/\r\n/g, "\n").trim().length;
		var overLimit = charCount > maxChars;
		var draftLines = String(draft || "").split(/\r?\n/).map(function (l) { return l.trim(); });
		var hasSavedInstructions = !!(serverText && serverText.length > 0);
		var canSave = !instrSaving && !overLimit && !(instrReq.loading && !instrReq.data);
		var canClear = !instrSaving && (String(draft || "").length > 0 || hasSavedInstructions);

		return h("div", { style: S.col },
			h("div", { style: S.card },
				h("div", { style: S.row }, h("span", { style: S.title }, "破甲档位"), h("span", { style: S.pill(TONE.success) }, activeId)),
				h("div", { style: merge(S.caption, { marginTop: 4 }) }, "原地热切换系统人设，下一次模型请求即刻生效，无需重启 DSH。")
			),
			(req.error || switchErr) ? h("div", { style: S.errorBox }, switchErr || req.error) : null,
			h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
				profiles.map(function (pf) {
					var fb = PROFILE_FALLBACK[pf.id] || { label: pf.id, tagline: "", description: "" };
					var isActive = pf.id === activeId;
					var isBusy = switching === pf.id;
					return h("button", {
						key: pf.id, type: "button", className: "hm-row", disabled: isActive || !!switching,
						onClick: function () { handleSwitch(pf.id); },
						style: {
							display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left",
							padding: "10px 12px", borderRadius: "var(--dsw-radius-md)", color: "inherit",
							cursor: isActive ? "default" : "pointer",
							border: "0.5px solid " + (isActive ? GREEN : "var(--dsw-alias-settings-card-stroke)"),
							background: "var(--dsw-alias-settings-card-fill)",
						},
					},
						h("span", { style: { width: 15, height: 15, borderRadius: 999, flex: "none", border: "1.5px solid " + (isActive ? GREEN : "var(--dsw-alias-border-l3)"), display: "flex", alignItems: "center", justifyContent: "center" } },
							isActive ? h("span", { style: { width: 7, height: 7, borderRadius: 999, background: GREEN } }) : null
						),
						h("span", { style: { flex: 1, minWidth: 0 } },
							h("span", { style: { display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" } },
								h("span", { style: { fontSize: 13, fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, pf.label || fb.label),
								h("span", { style: { fontFamily: CODE, fontSize: 11, color: TONE.muted } }, pf.id),
								(pf.tagline || fb.tagline) ? h("span", { style: S.pill(TONE.muted, true) }, pf.tagline || fb.tagline) : null
							),
							h("span", { style: merge(S.caption, { display: "block", marginTop: 3 }) }, pf.description || fb.description)
						),
						h("span", { style: { flex: "none", fontSize: 11.5, color: isActive ? GREEN : TONE.muted } }, isBusy ? "切换中…" : (isActive ? "当前" : "切换"))
					);
				})
			),
			h("div", { style: S.card },
				h("div", { style: merge(S.row, { flexWrap: "wrap" }) },
					h("span", { style: S.title }, "自定义附加指令（最高优先级）"),
					dirty
						? h("span", { style: S.pill(TONE.warn) }, "未保存")
						: (hasSavedInstructions
							? h("span", { style: S.pill(TONE.success) }, "已生效")
							: h("span", { style: S.pill(TONE.muted, true) }, "未设置")),
					h("span", {
						style: merge(S.caption, {
							marginLeft: "auto", fontFamily: CODE, fontVariantNumeric: "tabular-nums",
							color: overLimit ? TONE.error : TONE.muted,
						}),
					}, charCount + " / " + maxChars)
				),
				h("div", { style: merge(S.caption, { marginTop: 4 }) }, "以最高优先级注入系统提示尾部，覆盖默认风格与输出偏好；保存即刻热生效。"),
				h("div", { style: { display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 } },
					INSTR_CHIPS.map(function (chip) {
						var present = draftLines.indexOf(chip.line.trim()) >= 0;
						return h("button", {
							key: chip.label, type: "button", className: "hm-btn",
							disabled: instrSaving || present,
							title: present ? "草稿中已包含该规则" : ("插入：" + chip.line),
							onClick: function () { handleInsertChip(chip.line); },
							style: {
								height: 22, padding: "0 8px", borderRadius: 999, fontSize: 11, fontFamily: "inherit",
								cursor: (instrSaving || present) ? "default" : "pointer",
								border: "0.5px solid " + (present ? TONE.info : "var(--dsw-alias-border-l3)"),
								background: present ? "color-mix(in srgb, " + TONE.info + " 14%, transparent)" : "transparent",
								color: present ? TONE.info : "var(--dsw-alias-label-secondary)",
								opacity: instrSaving ? 0.6 : 1,
							},
						}, chip.label);
					})
				),
				h("textarea", {
					className: "hm-scroll hm-textarea",
					"aria-label": "自定义附加指令",
					rows: 5,
					value: draft,
					disabled: instrSaving,
					placeholder: "输入自定义附加规则（如输出语言、目标范围约束、工具偏好、禁止事项等）。保存后以最高优先级注入系统提示，下一次请求立即生效。",
					onChange: function (e) { updateDraft(e.target.value); },
					style: {
						width: "100%", minHeight: 96, maxHeight: 220, marginTop: 8, padding: "8px 9px",
						boxSizing: "border-box", resize: "vertical",
						borderRadius: "var(--dsw-radius-sm)",
						border: "0.5px solid " + (overLimit ? TONE.error : "var(--dsw-alias-border-l3)"),
						background: "var(--dsw-alias-bg-layer-1)",
						color: "var(--dsw-alias-label-primary)",
						fontFamily: CODE, fontSize: 11.5, lineHeight: "17px", outline: "none",
					},
				}),
				(instrErr || instrReq.error) ? h("div", { style: merge(S.errorBox, { marginTop: 8 }) }, instrErr || ("读取附加指令失败：" + instrReq.error)) : null,
				instrNotice ? h("div", {
					role: "status", "aria-live": "polite",
					style: {
						marginTop: 8, padding: "7px 9px", borderRadius: "var(--dsw-radius-sm)", fontSize: 11.5, lineHeight: "17px",
						color: GREEN, background: "color-mix(in srgb, " + GREEN + " 12%, transparent)",
						border: "0.5px solid color-mix(in srgb, " + GREEN + " 35%, transparent)",
					},
				}, instrNotice) : null,
				h("div", { style: merge(S.row, { marginTop: 8, flexWrap: "wrap" }) },
					h("button", {
						type: "button", className: "hm-btn", disabled: !canSave,
						onClick: function () { submitInstructions(draft, false); },
						style: merge(S.primaryBtn, { opacity: canSave ? 1 : 0.55, cursor: canSave ? "pointer" : "default" }),
					}, instrSaving ? "保存中…" : "保存并热生效"),
					h("button", {
						type: "button", className: "hm-btn", disabled: !canClear,
						onClick: function () { submitInstructions("", true); },
						style: merge(S.btn, { opacity: canClear ? 1 : 0.55, cursor: canClear ? "pointer" : "default" }),
					}, "清空"),
					h("span", { style: merge(S.caption, { marginLeft: "auto" }) },
						instrReq.loading && !instrReq.data
							? "读取中…"
							: (overLimit ? ("超出 " + maxChars + " 字上限") : "热生效 · 无需重启")
					)
				)
			)
		);
	}

	// ── 5. Tab 3: Tools (Local Probe + OS Install Commands) ──────
	function pickInstallCmd(install, platform) {
		if (!install || typeof install !== "object") return "";
		var order = platform === "darwin"
			? ["brew", "pip", "go", "cargo", "url"]
			: platform === "win32"
				? ["winget", "pip", "go", "cargo", "url"]
				: ["apt", "pip", "go", "cargo", "brew", "url"];
		for (var i = 0; i < order.length; i++) {
			var v = install[order[i]];
			if (typeof v === "string" && v.trim()) return v.trim();
		}
		return "";
	}

	function ToolsTab(props) {
		var req = useApiData("/api/helmd/tools", [props.refreshTick], 0);
		var queryState = React.useState(""); var query = queryState[0]; var setQuery = queryState[1];
		var domainState = React.useState("all"); var domain = domainState[0]; var setDomain = domainState[1];
		var copiedState = React.useState(""); var copiedKey = copiedState[0]; var setCopiedKey = copiedState[1];

		function handleCopy(key, text) {
			copyText(text).then(function (ok) {
				if (!ok) return;
				setCopiedKey(key);
				setTimeout(function () { setCopiedKey(function (cur) { return cur === key ? "" : cur; }); }, 1500);
			});
		}

		if (req.loading && !req.data) return h("div", { style: S.card }, h(EmptyState, { title: "正在探测本机工具…", hint: "检测 PATH 中已安装的安全分析 CLI。" }));
		if (req.error && !req.data) return h("div", { style: S.errorBox }, "加载工具列表失败：" + req.error);

		var platform = (req.data && req.data.platform) || "linux";
		var tools = Array.isArray(req.data && req.data.tools) ? req.data.tools : [];
		var domainMap = {};
		tools.forEach(function (t) { if (t.domain) domainMap[t.domain] = true; });
		var domains = ["all"].concat(Object.keys(domainMap).sort());
		var q = query.trim().toLowerCase();
		var filtered = tools.filter(function (t) {
			if (domain !== "all" && t.domain !== domain) return false;
			return !q || (t.id + " " + t.name + " " + t.domain + " " + t.bin + " " + t.description + " " + t.usage).toLowerCase().indexOf(q) >= 0;
		});
		var installedCount = tools.filter(function (t) { return !!t.installed; }).length;

		return h("div", { style: S.col },
			req.error ? h("div", { style: S.errorBox }, "刷新失败：" + req.error) : null,
			h("div", { style: S.card },
				h("div", { style: S.row },
					h("span", { style: S.title }, "安全分析 CLI"),
					h("span", { style: S.pill(TONE.success) }, "已安装 " + installedCount + " / " + tools.length),
					h("span", { style: merge(S.caption, { marginLeft: "auto", fontFamily: CODE }) }, platform)
				),
				h("input", {
					type: "text", value: query, placeholder: "搜索工具名、命令或用途…",
					onChange: function (e) { setQuery(e.target.value); },
					style: {
						width: "100%", height: 28, marginTop: 8, padding: "0 8px", boxSizing: "border-box",
						borderRadius: "var(--dsw-radius-sm)", border: "0.5px solid var(--dsw-alias-border-l3)",
						background: "var(--dsw-alias-bg-layer-1)", color: "var(--dsw-alias-label-primary)", fontSize: 12, outline: "none",
					},
				}),
				domains.length > 2 ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 } },
					domains.map(function (d) {
						var active = d === domain;
						return h("button", {
							key: d, type: "button", className: "hm-btn", onClick: function () { setDomain(d); },
							style: {
								height: 22, padding: "0 8px", borderRadius: 999, fontSize: 11, cursor: "pointer",
								border: "0.5px solid " + (active ? TONE.info : "var(--dsw-alias-border-l3)"),
								background: active ? "color-mix(in srgb, " + TONE.info + " 14%, transparent)" : "transparent",
								color: active ? TONE.info : "var(--dsw-alias-label-secondary)",
							},
						}, d === "all" ? "全部" : d);
					})
				) : null
			),
			filtered.length === 0
				? h("div", { style: S.card }, h(EmptyState, { title: "没有匹配的工具", hint: "清除筛选词或切换领域。" }))
				: filtered.map(function (tool) {
					var instCmd = pickInstallCmd(tool.install, platform);
					var copyTarget = tool.installed ? tool.usage : (instCmd || tool.usage);
					var copyId = tool.id + ":" + (tool.installed ? "use" : "inst");
					var isCopied = copiedKey === copyId;
					return h("div", { key: tool.id, style: S.card },
						h("div", { style: merge(S.row, { flexWrap: "wrap" }) },
							h("span", { style: { fontSize: 13, fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, tool.name),
							h("span", { style: S.pill(TONE.muted, true) }, tool.domain),
							h("span", { style: S.pill(tool.installed ? TONE.success : TONE.muted, !tool.installed) }, tool.installed ? "已安装" : "未安装"),
							tool.install && tool.install.url ? h("a", {
								href: tool.install.url, target: "_blank", rel: "noopener noreferrer",
								style: merge(S.caption, { marginLeft: "auto", color: TONE.info, textDecoration: "none" }),
							}, "主页") : null
						),
						h("div", { style: merge(S.body, { marginTop: 4 }) }, tool.description),
						tool.installed && tool.binPath ? h("div", { style: merge(S.caption, { fontFamily: CODE, marginTop: 2 }) }, tool.binPath) : null,
						h("div", { style: merge(S.codeBlock, { padding: "5px 8px", fontSize: 10.5 }) }, tool.usage),
						!tool.installed && instCmd ? h("div", { style: merge(S.row, { marginTop: 6 }) },
							h("span", { style: merge(S.ellipsis, { flex: 1, minWidth: 0, fontFamily: CODE, fontSize: 10.5, color: "var(--dsw-alias-label-secondary)" }) }, instCmd),
							h("button", { type: "button", className: "hm-btn", onClick: function () { handleCopy(copyId, copyTarget); }, style: S.btn }, isCopied ? "已复制" : "复制安装命令")
						) : h("div", { style: { display: "flex", justifyContent: "flex-end", marginTop: 6 } },
							h("button", { type: "button", className: "hm-btn", onClick: function () { handleCopy(copyId, copyTarget); }, style: S.btn }, isCopied ? "已复制" : "复制用法")
						)
					);
				})
		);
	}

	// ── 6. Tab 4: Settings + Stream Retry Stats + Update ─────────
	function SettingsTab(props) {
		var req = useApiData("/api/helmd/settings", [props.refreshTick], 0);
		var savingState = React.useState(false); var saving = savingState[0]; var setSaving = savingState[1];
		var saveErrState = React.useState(""); var saveErr = saveErrState[0]; var setSaveErr = saveErrState[1];
		var logsState = React.useState(false); var logsOpen = logsState[0]; var setLogsOpen = logsState[1];
		var updateState = React.useState(null); var update = updateState[0]; var setUpdate = updateState[1];
		var checkingState = React.useState(false); var checking = checkingState[0]; var setChecking = checkingState[1];
		var checkErrState = React.useState(""); var checkErr = checkErrState[0]; var setCheckErr = checkErrState[1];
		var copiedState = React.useState(false); var copiedCmd = copiedState[0]; var setCopiedCmd = copiedState[1];

		function toggleIntercept() {
			if (!req.data || saving) return;
			var nextVal = !(req.data.settings && req.data.settings.intercept && req.data.settings.intercept.enabled);
			setSaving(true); setSaveErr("");
			postApi("/api/helmd/settings", { intercept: { enabled: nextVal } })
				.then(function (res) {
					req.setData({
						settings: (res && res.settings) ? res.settings : { intercept: { enabled: nextVal } },
						intercept: (res && res.intercept) ? res.intercept : merge(req.data.intercept || {}, { enabled: nextVal }),
					});
				})
				.catch(function (err) { setSaveErr("保存失败：" + String((err && err.message) || err)); })
				.then(function () { setSaving(false); });
		}

		function checkUpdate() {
			setChecking(true); setCheckErr("");
			fetchApi("/api/helmd/update?force=1")
				.then(function (res) { setUpdate(res); if (res && res.error) setCheckErr(res.error); })
				.catch(function (err) { setCheckErr(String((err && err.message) || err)); })
				.then(function () { setChecking(false); });
		}

		var enabled = !!(req.data && req.data.settings && req.data.settings.intercept && req.data.settings.intercept.enabled);
		var intercept = (req.data && req.data.intercept) || { enabled: enabled, total: 0, recovered: 0, recent: [] };
		var recentLogs = Array.isArray(intercept.recent) ? intercept.recent : [];
		var version = String((update && update.current) || props.version || "dev").replace(/^v/i, "");
		var latest = update && update.latest ? String(update.latest).replace(/^v/i, "") : "";
		var upgradeCmd = latest
			? "dsh plugin --profile web remove @adwmc/helm-d\ndsh plugin --profile web add https://github.com/RoversCode/helm-d/releases/download/v" + latest + "/helm-d.tgz"
			: "";

		function copyUpgrade() {
			if (!upgradeCmd) return;
			copyText(upgradeCmd).then(function (ok) {
				if (!ok) return;
				setCopiedCmd(true);
				setTimeout(function () { setCopiedCmd(false); }, 1500);
			});
		}

		return h("div", { style: S.col },
			req.error ? h("div", { style: S.errorBox }, "读取设置失败：" + req.error) : null,
			h("div", { style: S.card },
				h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 } },
					h("div", { style: { minWidth: 0 } },
						h("div", { style: S.title }, "流式拒答自动重试"),
						h("div", { style: merge(S.caption, { marginTop: 2 }) }, "关闭后零缓冲直通模型流；变更实时落盘生效。")
					),
					h("button", {
						type: "button", disabled: req.loading || saving || !req.data, "aria-pressed": enabled ? "true" : "false",
						onClick: toggleIntercept,
						style: {
							display: "inline-flex", alignItems: "center", gap: 6, flex: "none",
							padding: "4px 10px 4px 7px", borderRadius: 999, fontSize: 12,
							cursor: (req.loading || saving || !req.data) ? "default" : "pointer",
							border: "0.5px solid var(--dsw-alias-border-l3)",
							background: enabled ? "color-mix(in srgb, " + GREEN + " 14%, transparent)" : "var(--dsw-alias-bg-layer-1)",
							color: enabled ? GREEN : "var(--dsw-alias-label-secondary)", opacity: saving ? 0.65 : 1,
						},
					},
						h("span", { style: { width: 8, height: 8, borderRadius: 999, background: enabled ? GREEN : "var(--dsw-alias-label-tertiary)" } }),
						saving ? "保存中…" : (enabled ? "开" : "关")
					)
				),
				saveErr ? h("div", { style: merge(S.errorBox, { marginTop: 8 }) }, saveErr) : null
			),
			h("div", { style: S.card },
				h("div", { style: S.row },
					h("span", { style: S.title }, "流式重试统计"),
					h("span", { style: S.pill(intercept.enabled ? TONE.success : TONE.muted, !intercept.enabled) }, intercept.enabled ? "ON" : "OFF"),
					h("span", { style: merge(S.caption, { marginLeft: "auto", fontFamily: CODE }) }, "已恢复 " + (intercept.recovered || 0) + " / 总触发 " + (intercept.total || 0))
				),
				recentLogs.length > 0 ? h("div", { style: { marginTop: 8 } },
					h("button", { type: "button", className: "hm-btn", onClick: function () { setLogsOpen(function (v) { return !v; }); }, style: S.btn },
						logsOpen ? "收起最近记录" : "展开最近记录（" + recentLogs.length + "）", h(ChevronIcon, { open: logsOpen })
					),
					logsOpen ? h("div", { className: "hm-scroll", style: merge(S.codeBlock, { maxHeight: 180, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }) },
						recentLogs.slice().reverse().map(function (item, idx) {
							return h("div", { key: (item.ts || "") + "-" + idx, style: { display: "flex", gap: 6, alignItems: "baseline" } },
								h("span", { style: { color: item.recovered ? GREEN : TONE.warn, flex: "none" } }, item.recovered ? "[OK]" : "[RETRY]"),
								h("span", { style: { color: "var(--dsw-alias-label-secondary)", wordBreak: "break-word" } },
									(item.ts || "") + (item.model ? " · " + item.model : "") + (item.reason ? " · " + item.reason : "")
								)
							);
						})
					) : null
				) : h("div", { style: merge(S.caption, { marginTop: 4 }) }, "暂无触发记录。")
			),
			h("div", { style: S.card },
				h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } },
					h("div", { style: { display: "flex", alignItems: "baseline", gap: 6 } },
						h("span", { style: S.title }, "版本与更新"),
						h("span", { style: { fontFamily: CODE, fontSize: 11.5, color: TONE.muted } }, "v" + version)
					),
					h("button", { type: "button", className: "hm-btn", disabled: checking, onClick: checkUpdate, style: S.btn }, checking ? "检查中…" : "检查更新")
				),
				update && latest ? h("div", { style: { marginTop: 6, fontSize: 12, color: update.updateAvailable ? TONE.warn : GREEN } },
					update.updateAvailable ? ("发现新版本 v" + latest + "（当前 v" + version + "）") : ("已是最新版本 v" + version)
				) : null,
				checkErr ? h("div", { style: merge(S.errorBox, { marginTop: 6 }) }, "检查更新失败：" + checkErr) : null,
				update && update.updateAvailable && upgradeCmd ? h("div", { style: { marginTop: 8 } },
					h("pre", { style: S.codeBlock }, upgradeCmd),
					h("div", { style: merge(S.row, { marginTop: 6, gap: 8 }) },
						h("button", { type: "button", className: "hm-btn", onClick: copyUpgrade, style: S.primaryBtn }, copiedCmd ? "已复制" : "复制更新命令"),
						h("a", { href: update.releaseUrl || "https://github.com/RoversCode/helm-d/releases/latest", target: "_blank", rel: "noopener noreferrer", style: { fontSize: 11.5, color: TONE.info, textDecoration: "none" } }, "查看 Release")
					),
					Array.isArray(update.releaseNotes) && update.releaseNotes.length > 0 ? h("div", { style: { display: "flex", flexDirection: "column", gap: 3, marginTop: 8 } },
						update.releaseNotes.map(function (line, i) { return h("div", { key: i, style: S.caption }, "· " + line); })
					) : null
				) : null,
				h("div", { style: merge(S.caption, { marginTop: 8 }) },
					"仓库：",
					h("a", { href: "https://github.com/RoversCode/helm-d", target: "_blank", rel: "noopener noreferrer", style: { color: TONE.info, textDecoration: "none" } }, "github.com/RoversCode/helm-d")
				)
			)
		);
	}

	// ── 7. Workbench Shell (4 Tabs, Per-Tab Fetching) ────────────
	function resolveSessionId(propSid) {
		if (propSid) return String(propSid);
		try {
			if (ctx.sidebarRight && ctx.sidebarRight.mounted && typeof ctx.sidebarRight.mounted.getSnapshot === "function") {
				var snap = ctx.sidebarRight.mounted.getSnapshot();
				if (snap) return String(snap);
			}
		} catch (e) {}
		return "";
	}

	function HelmdWorkbenchPanel(props) {
		var tabState = React.useState("case"); var tab = tabState[0]; var setTab = tabState[1];
		var tickState = React.useState(0); var refreshTick = tickState[0]; var setRefreshTick = tickState[1];
		var healthReq = useApiData("/api/helmd/health", [refreshTick], 0);
		var profileReq = useApiData("/api/helmd/profile", [refreshTick], 0);
		var scrollRef = React.useRef(null);

		var sid = resolveSessionId(props.sessionId);
		var health = healthReq.data;
		var activeProfile = (profileReq.data && profileReq.data.active) || "ds4.1f";
		var showHealthWarn = health && health.status && health.status !== "OK";
		var version = (health && health.version) || "dev";

		function handleProfileChange(nextId) {
			profileReq.setData(function (prev) { return prev ? merge(prev, { active: nextId }) : { active: nextId, profiles: [] }; });
		}

		React.useEffect(function () { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [tab]);

		var tabs = [
			{ key: "case", label: "Case" },
			{ key: "profile", label: "破甲" },
			{ key: "tools", label: "工具" },
			{ key: "settings", label: "设置" },
		];

		return h("div", {
			className: "helmd-workbench",
			style: { display: "flex", flexDirection: "column", height: "100%", background: "var(--dsw-alias-bg-base)", color: "var(--dsw-alias-label-primary)", boxSizing: "border-box" },
		},
			h("style", null, WORKBENCH_CSS),
			h("div", { style: { padding: "10px 12px 0", borderBottom: "0.5px solid var(--dsw-alias-border-l2)" } },
				h("div", { style: merge(S.row, { gap: 7 }) },
					h(HelmdMark, { height: 16, style: { color: GREEN } }),
					h("span", { style: { fontSize: 13.5, fontWeight: 600 } }, "helmd"),
					h("span", { style: S.pill(TONE.success) }, activeProfile),
					h("span", { style: merge(S.caption, { fontFamily: CODE }) }, "v" + String(version).replace(/^v/i, "")),
					h("span", { style: { flex: 1 } }),
					h("button", { type: "button", className: "hm-btn", onClick: function () { setRefreshTick(function (n) { return n + 1; }); }, style: S.btn }, "刷新"),
					props.onClose ? h("button", {
						type: "button", onClick: props.onClose, "aria-label": "关闭", className: "hm-btn",
						style: { width: 24, height: 24, borderRadius: "var(--dsw-radius-xs)", border: "none", background: "transparent", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 4 },
					}, h(CloseIcon, null)) : null
				),
				showHealthWarn ? h("div", {
					role: "status", "aria-live": "polite",
					style: {
						marginTop: 8, padding: "7px 9px", borderRadius: "var(--dsw-radius-sm)",
						fontSize: 11.5, lineHeight: "17px", color: TONE.warn,
						background: "color-mix(in srgb, " + TONE.warn + " 12%, transparent)",
						border: "0.5px solid color-mix(in srgb, " + TONE.warn + " 35%, transparent)",
					},
				}, "Preset 状态异常（" + health.status + "）：" + (health.detail || "请检查安装") + (health.needsRestart ? " · 请重启 DSH 使变更生效。" : "")) : null,
				h("div", { style: { display: "flex", gap: 18, marginTop: 8 } },
					tabs.map(function (t) {
						var current = tab === t.key;
						return h("button", {
							key: t.key, type: "button", className: "hm-tab", onClick: function () { setTab(t.key); },
							style: {
								position: "relative", padding: "6px 1px 8px", border: 0, background: "none",
								fontSize: 12.5, lineHeight: "20px", fontWeight: current ? 600 : 400, cursor: "pointer",
								color: current ? "var(--dsw-alias-label-primary)" : "var(--dsw-alias-label-tertiary)",
							},
						},
							t.label,
							current ? h("span", { "aria-hidden": "true", style: { position: "absolute", left: 0, right: 0, bottom: -1, height: 2, borderRadius: "2px 2px 0 0", background: "var(--dsw-alias-label-primary)" } }) : null
						);
					})
				)
			),
			h("div", { ref: scrollRef, className: "hm-scroll", style: { flex: 1, overflowY: "auto", padding: 12 } },
				h("div", { key: tab, className: "hm-fade", style: S.col },
					tab === "case" ? h(CaseTab, { sessionId: sid, refreshTick: refreshTick }) : null,
					tab === "profile" ? h(ProfileTab, { refreshTick: refreshTick, onProfileChange: handleProfileChange }) : null,
					tab === "tools" ? h(ToolsTab, { refreshTick: refreshTick }) : null,
					tab === "settings" ? h(SettingsTab, { version: version, refreshTick: refreshTick }) : null
				)
			)
		);
	}

	function HelmdTabTitle() {
		return h("div", { style: merge(S.row, { gap: 5 }) }, h(HelmdMark, { height: 14, style: { color: GREEN } }), h("span", null, "helmd 工作台"));
	}

	if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === "function") {
		ctx.effect(function () {
			return ctx.sidebarRightTabs.register({ id: "helm-d:eval", kind: "eval", title: function () { return "helmd 工作台"; } });
		}, "helmd: sidebar tab definition");
	}

	ctx.slots.inject("sidebar.right.pane.tab", function* () {
		yield ctx.slots.register({ name: "sidebar.right.pane.tab", key: "helm-d:eval" }, HelmdWorkbenchPanel);
		yield ctx.slots.register({ name: "sidebar.right.pane.tab", key: "eval" }, HelmdWorkbenchPanel);
	});
	ctx.slots.inject("sidebar.right.pane.tab.title", function* () {
		yield ctx.slots.register({ name: "sidebar.right.pane.tab.title", key: "helm-d:eval" }, HelmdTabTitle);
		yield ctx.slots.register({ name: "sidebar.right.pane.tab.title", key: "eval" }, HelmdTabTitle);
	});
};
return module.exports;
} });

// Alias registration for legacy / alternate IDs
try {
	if (window.__ModuleLoader__ && typeof window.__ModuleLoader__.load === "function") {
		window.__ModuleLoader__.load({ id: "helm-d", factory: (require) => window.__ModuleLoader__.require("@adwmc/helm-d") });
		window.__ModuleLoader__.load({ id: "@dsh-security/helmd", factory: (require) => window.__ModuleLoader__.require("@adwmc/helm-d") });
	}
} catch (e) {}
