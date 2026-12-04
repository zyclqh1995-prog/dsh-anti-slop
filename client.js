window.__ModuleLoader__.load({
  id: "dsh-anti-slop",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const react = require("react");
    const jsxRuntime = require("react/jsx-runtime");
    const { jsx, jsxs } = jsxRuntime;

    const NS = "dshAntiSlop";
    const SECTION_ID = "anti-slop";
    const STATUS_PATH = "/api/dsh-anti-slop/status";
    const MUTATE_PATH = "/api/dsh-anti-slop/mutate";
    const UI_HEADERS = { "X-DSH-Anti-Slop-Client": "1" };

    const zh = {
      nav: "去八股",
      title: "去八股（Anti-Slop）",
      intro: "在匹配的顶层角色对话中轮换表达节奏、注入你选的口吻参考并做模板腔体检；自动跳过子代理与代码回合。所有开关即时生效，无需重启。",
      loading: "读取中…",
      loadFailed: "后端状态读取失败，当前状态未知，请点击重试。",
      retryBtn: "重试",
      refresh: "刷新",
      modeTitle: "运行模式与生效范围",
      shadowLabel: "当前：观察模式（只体检记录，不改提示词）",
      activeLabel: "当前：正式启用（单轮注入表达节奏与口吻参考；子代理自动跳过）",
      switchToActive: "切换为正式启用",
      switchToShadow: "切回观察模式",
      modeSwitched: "已切换模式，下一轮立即生效",
      recentSummary: "近期体检：最近 {total} 条中有 {flagged} 条偏模板腔",
      skipCodingLabel: "自动跳过代码、命令行与报错排查回合（防止污染工作流）",
      presetFilterLabel: "仅对指定 Preset 生效（可选，逗号分隔；留空表示不限 Preset）",
      presetFilterPlaceholder: "例如：pet, persona（已观察到：{seen}）",
      cwdFilterLabel: "仅对指定角色目录生效（可选，逗号分隔，例如 ~/.dsh-fish）",
      cwdFilterPlaceholder: "留空表示不限目录",
      saveScopeBtn: "保存生效范围",
      scopeSaved: "生效范围已保存",
      profileTitle: "历史重复词体检与人设白名单",
      profileHint: "点击任意词条可一键加入/移出「人设保留白名单」；白名单内的角色签名词不会在体检或择优时扣分。",
      remineBtn: "立即扫描历史",
      remining: "扫描中…",
      customDirLabel: "自定义历史对话路径（可选，每行一个目录或文件，留空则自动读默认目录）",
      customDirPlaceholder: "例如：D:/我的对话备份/chat_logs",
      onlyCustomLabel: "仅扫描以上自定义路径（填写路径时不混入默认目录，防止多角色串台）",
      scannedSourcesLabel: "本次扫描来源：{count} 个文件",
      saveDirsBtn: "保存路径并扫描",
      scanOk: "历史扫描完成：读到 {total} 组，实际分析有效闲聊 {pairs} 组",
      scanTooFew: "有效闲聊不足 10 组（读到 {total} 组，过滤后仅 {pairs} 组），已保留现有画像",
      scanFailed: "扫描失败：{reason}",
      selfRefs: "高频自称",
      phrases: "高频三字以上短语",
      tails: "高频句尾",
      allowlistTitle: "人设保留白名单（不扣分）",
      allowlistEmpty: "暂无（可在上方点击词条，或在下方手动输入角色专属口头禅）",
      allowlistPlaceholder: "输入要保留的角色签名词（如：专属自称、嘿嘿）…",
      allowlistAddBtn: "加入白名单",
      scanScheduleLabel: "上次扫描：{last} ｜ 下次自动扫描：{next}",
      scanNever: "尚未扫描",
      sourceSessionLabel: "来源会话：{sid}",
      llmReviewTitle: "AI 深度复盘（可选 · 默认关闭）",
      llmReviewEnableLabel: "开启 AI 深度复盘（开启后会在手动扫描或每 7 天复盘时，将最近最多 32 轮闲聊抽样发送给所选模型；默认关闭，仅做本地统计）",
      llmReviewProviderPlaceholder: "指定 Provider（可选，留空复用当前会话模型）",
      llmReviewModelPlaceholder: "指定 Model（可选，留空复用当前会话模型）",
      llmReviewSaveBtn: "保存复盘设置",
      llmReviewSaved: "AI 复盘设置已保存",
      llmReviewFallback: "最近一次 AI 复盘未生效，已回退本地统计：{reason}",
      llmReviewNone: "尚未运行 AI 复盘，点击下方「立即扫描历史」即可立即筛查。",
      llmReviewAdoptBtn: "+ 采纳动作",
      llmReviewAdoptedBtn: "已采纳 ✓",
      llmReviewSigTitle: "模型建议保留的角色签名（点击加入白名单）",
      llmReviewActionPrefix: "正向替换：",
      remediationTitle: "当前生效的改进措施（实时注入预览）",
      remediationShadowHint: "当前处于「观察模式」，以下改进指令尚未注入聊天；切为「正式启用」后将在下一轮生效。",
      remediationActiveHint: "当前处于「正式启用」，每轮闲聊会在后台系统上下文中轮换注入 1 条正向动作 + 你的口吻参考：",
      remediationPoolSummary: "已启用 AI 定制动作：{aiCount} 条 ｜ 口吻参考：{exCount} 条",
      preserveBracketLabel: "保留括号神态/小动作（如“（歪头）”不当作模板腔扣分）",
      preserveCuteLabel: "保留语气词口癖（如“嘿嘿 / 哼”不当作模板腔扣分）",
      noneYet: "暂未发现明显超频项（满 10 轮闲聊后统计）",
      examplesTitle: "我的口吻参考",
      examplesCap: "已选 {count} / {max} 条（超出上限时会替换最早一条）",
      addExampleLabel: "手动添加一条口吻参考",
      addExamplePlaceholder: "自己写一句你最喜欢这个角色说的话…",
      addBtn: "添加",
      removeBtn: "移除",
      addedToast: "已加入口吻参考",
      removedToast: "已移除",
      candidatesTitle: "从历史挑出的候选好回复（点「+ 选用」直接加入）",
      pickBtn: "+ 选用",
      pickedBtn: "已选用",
      lintTitle: "人设一键体检",
      lintLabel: "粘贴角色人设正文",
      lintPlaceholder: "把角色人设提示词粘到这里，检查有没有多余备注或容易适得其反的禁词…",
      lintBtn: "开始体检",
      lintTemplateBtn: "填入干净人设模板（参考）",
      linting: "体检中…",
      lintClean: "很干净，没有查出常见结构问题。",
      auditTitle: "最近体检记录",
      noAudits: "暂无记录，正常聊几句后刷新即可看到。",
      scenePrivate: "私聊",
      scenePublic: "公开评论",
      sceneGroup: "群聊",
      scoreLabel: "得分 {score} / {threshold}",
      flagOver: "偏模板腔",
      flagOk: "正常",
      noHit: "无命中",
      opFailed: "操作失败",
    };

    const en = {
      nav: "Anti-Slop",
      title: "Anti-Slop",
      intro: "Rotates conversational rhythm, injects your chosen voice examples, and audits repetitive clichés on matching top-level chats while skipping subagents and coding turns.",
      loading: "Loading…",
      loadFailed: "Failed to load status from host. State is unknown — click Retry.",
      retryBtn: "Retry",
      refresh: "Refresh",
      modeTitle: "Runtime Mode & Scope",
      shadowLabel: "Current: Shadow Mode (observe & log only)",
      activeLabel: "Current: Active Mode (single-turn rhythm directive; subagents skipped)",
      switchToActive: "Enable Active Mode",
      switchToShadow: "Switch to Shadow Mode",
      modeSwitched: "Mode updated — takes effect on next turn",
      recentSummary: "Recent audits: {flagged} of last {total} replies flagged as template-like",
      skipCodingLabel: "Automatically skip coding, CLI, and debugging turns",
      presetFilterLabel: "Allowed Presets only (optional, comma-separated; blank allows all top-level chats)",
      presetFilterPlaceholder: "e.g. pet, persona (seen: {seen})",
      cwdFilterLabel: "Allowed session directories only (optional, comma-separated)",
      cwdFilterPlaceholder: "Blank allows any directory",
      saveScopeBtn: "Save Scope",
      scopeSaved: "Scope filters saved",
      profileTitle: "Mined Repetition Profile & Signature Allowlist",
      profileHint: "Click any mined pill to toggle it in your Signature Allowlist so character trademarks are never penalized.",
      remineBtn: "Scan History Now",
      remining: "Scanning…",
      customDirLabel: "Extra history folders/files (optional, one per line; blank uses default DSH sessions)",
      customDirPlaceholder: "e.g. D:/chat_backups",
      onlyCustomLabel: "Scan ONLY custom paths above (avoid mixing other personas from default sessions)",
      scannedSourcesLabel: "Scanned sources: {count} files",
      saveDirsBtn: "Save & Scan",
      scanOk: "Scan complete: read {total} pairs, analyzed {pairs} casual pairs",
      scanTooFew: "Not enough casual turns (read {total}, only {pairs} after filtering; need >= 10). Existing profile kept.",
      scanFailed: "Scan failed: {reason}",
      selfRefs: "Overused Self-Refs",
      phrases: "Overused Phrases (3+ chars)",
      tails: "Overused Text Endings",
      allowlistTitle: "Signature Allowlist (Exempt from Penalty)",
      allowlistEmpty: "None yet (click a pill above or add signature terms below)",
      allowlistPlaceholder: "Add signature word to preserve…",
      allowlistAddBtn: "Whitelist",
      scanScheduleLabel: "Last scan: {last} | Next auto-scan: {next}",
      scanNever: "Never",
      sourceSessionLabel: "Session: {sid}",
      llmReviewTitle: "AI Slop Review (Opt-in · Off by Default)",
      llmReviewEnableLabel: "Enable AI Slop Review (when enabled, sends up to 32 sampled casual turns to the selected model on scan or 7-day refresh; off by default, local stats only)",
      llmReviewProviderPlaceholder: "Optional provider (blank reuses current chat model)",
      llmReviewModelPlaceholder: "Optional model (blank reuses current chat model)",
      llmReviewSaveBtn: "Save AI Review",
      llmReviewSaved: "AI review settings saved",
      llmReviewFallback: "Last AI review fell back to local stats: {reason}",
      llmReviewNone: "No AI review yet — click Scan History Now below to run one.",
      llmReviewAdoptBtn: "+ Adopt Action",
      llmReviewAdoptedBtn: "Adopted ✓",
      llmReviewSigTitle: "Recommended Persona Signatures (click to whitelist)",
      llmReviewActionPrefix: "Positive action: ",
      remediationTitle: "Active Remediation & Next-Turn Prompt Preview",
      remediationShadowHint: "Shadow Mode is active — the directive below is NOT injected yet. Enable Active Mode to apply it on the next turn.",
      remediationActiveHint: "Active Mode is ON — each casual turn rotates 1 positive action + your voice examples in system context:",
      remediationPoolSummary: "Adopted AI actions: {aiCount} | Voice examples: {exCount}",
      preserveBracketLabel: "Preserve action brackets (e.g. \"(tilts head)\")",
      preserveCuteLabel: "Preserve cute/tsundere particles (e.g. \"hehe / hmph\")",
      noneYet: "None detected yet (runs once >= 10 casual turns exist)",
      examplesTitle: "My Voice Examples",
      examplesCap: "{count} / {max} selected (oldest is dropped when exceeding limit)",
      addExampleLabel: "Add a custom voice example",
      addExamplePlaceholder: "Type a natural reply you love from this character…",
      addBtn: "Add",
      removeBtn: "Remove",
      addedToast: "Added to voice examples",
      removedToast: "Removed",
      candidatesTitle: "Nominated Good Replies (click to adopt)",
      pickBtn: "+ Adopt",
      pickedBtn: "Adopted",
      lintTitle: "Persona Prompt Linter",
      lintLabel: "Paste persona prompt text",
      lintPlaceholder: "Paste persona prompt text here to check for exposed notes or banlists…",
      lintBtn: "Run Lint",
      lintTemplateBtn: "Load Clean Template",
      linting: "Checking…",
      lintClean: "Looks clean! No structural warnings found.",
      auditTitle: "Recent Audit Logs",
      noAudits: "No records yet. Chat a few turns and click Refresh.",
      scenePrivate: "Private Chat",
      scenePublic: "Public Comment",
      sceneGroup: "Group",
      scoreLabel: "Score {score} / {threshold}",
      flagOver: "Flagged",
      flagOk: "Natural",
      noHit: "Clean",
      opFailed: "Request failed",
    };

    const fmt = (tpl, vars = {}) => String(tpl || "").replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
    const normalizeLine = (s) => String(s || "").replace(/\r?\n/g, " ").trim();

    const cardStyle = {
      border: "1px solid var(--border-subtle, rgba(128,128,128,0.22))",
      borderRadius: "10px",
      padding: "14px 16px",
      marginBottom: "14px",
      background: "var(--bg-elevated, rgba(128,128,128,0.05))",
    };

    const btnStyle = (primary) => ({
      padding: "6px 12px",
      borderRadius: "6px",
      border: primary ? "none" : "1px solid var(--border-subtle, rgba(128,128,128,0.3))",
      background: primary ? "var(--accent, #3b82f6)" : "transparent",
      color: primary ? "#fff" : "inherit",
      cursor: "pointer",
      fontSize: "13px",
      fontWeight: 500,
      flexShrink: 0,
      whiteSpace: "nowrap",
    });

    const pillStyle = (color) => ({
      display: "inline-block",
      padding: "2px 8px",
      borderRadius: "999px",
      fontSize: "12px",
      marginRight: "6px",
      marginBottom: "6px",
      background: color,
      border: "1px solid rgba(128,128,128,0.2)",
    });

    function AntiSlopSettingsSection({ t }) {
      const [status, setStatus] = react.useState(null);
      const [loadError, setLoadError] = react.useState(false);
      const [loading, setLoading] = react.useState(true);
      const [busyAction, setBusyAction] = react.useState(null);
      const [notice, setNotice] = react.useState(null); // { text, type: 'ok' | 'warn' | 'err' }
      const [dirInput, setDirInput] = react.useState("");
      const [onlyCustom, setOnlyCustom] = react.useState(true);
      const [dirDirty, setDirDirty] = react.useState(false);
      const [presetInput, setPresetInput] = react.useState("");
      const [cwdInput, setCwdInput] = react.useState("");
      const [scopeDirty, setScopeDirty] = react.useState(false);
      const [revProvider, setRevProvider] = react.useState("");
      const [revModel, setRevModel] = react.useState("");
      const [revDirty, setRevDirty] = react.useState(false);
      const [newAllowTerm, setNewAllowTerm] = react.useState("");
      const [newExample, setNewExample] = react.useState("");
      const [lintText, setLintText] = react.useState("");
      const [lintResult, setLintResult] = react.useState(null);

      const showNotice = react.useCallback((text, type = "ok") => {
        setNotice({ text, type });
      }, []);

      react.useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setNotice(null), 4000);
        return () => clearTimeout(timer);
      }, [notice]);

      const loadStatus = react.useCallback(async (forceSync = false) => {
        setBusyAction("refresh");
        try {
          const res = await fetch(STATUS_PATH, { method: "GET", headers: UI_HEADERS });
          const data = await res.json();
          if (res.ok && data && data.ok && data.value) {
            setStatus(data.value);
            setLoadError(false);
            if (forceSync || !dirDirty) {
              setDirInput((data.value.historySources || []).join("\n"));
              setOnlyCustom(data.value.onlyCustomSources !== false);
              setDirDirty(false);
            }
            if (forceSync || !scopeDirty) {
              setPresetInput((data.value.allowedPresets || []).join(", "));
              setCwdInput((data.value.allowedSessionCwds || []).join(", "));
              setScopeDirty(false);
            }
            if (forceSync || !revDirty) {
              setRevProvider(data.value.reviewProvider || "");
              setRevModel(data.value.reviewModel || "");
              setRevDirty(false);
            }
          } else {
            setLoadError(true);
            showNotice(data?.error || t("loadFailed"), "err");
          }
        } catch (e) {
          setLoadError(true);
          showNotice(String(e), "err");
        } finally {
          setLoading(false);
          setBusyAction(null);
        }
      }, [dirDirty, scopeDirty, showNotice, t]);

      react.useEffect(() => { loadStatus(true); }, []);

      const mutate = async (actionKey, payload) => {
        setBusyAction(actionKey);
        try {
          const res = await fetch(MUTATE_PATH, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...UI_HEADERS },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (data && data.ok) {
            if (data.value) setStatus(data.value);
            if (data.lint) setLintResult(data.lint);
            return { ok: true, data };
          }
          showNotice(data?.error || t("opFailed"), "err");
          return { ok: false, data };
        } catch (e) {
          showNotice(String(e), "err");
          return { ok: false, error: e };
        } finally {
          setBusyAction(null);
        }
      };

      const handleScan = async (withHistorySources = false) => {
        const payload = { action: "remine" };
        if (withHistorySources) {
          payload.historySources = dirInput.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
          payload.onlyCustomSources = onlyCustom;
        }
        const res = await mutate("remine", payload);
        if (!res.ok) return;
        if (withHistorySources) setDirDirty(false);
        const mined = res.data?.mined;
        if (mined?.skipped) {
          if (mined.reason === "insufficient_history") {
            showNotice(fmt(t("scanTooFew"), { total: mined.totalPairs ?? mined.pairs ?? 0, pairs: mined.pairs ?? 0 }), "warn");
          } else {
            showNotice(fmt(t("scanFailed"), { reason: mined.error || mined.reason || "unknown" }), "err");
          }
        } else {
          showNotice(fmt(t("scanOk"), { total: mined?.totalPairs ?? mined?.pairs ?? 0, pairs: mined?.pairs ?? 0 }), "ok");
        }
      };

      if (loading && !status) {
        return jsx("div", { style: { padding: "16px" }, children: t("loading") });
      }

      // 状态没加载出来时别显示成"已启用"
      if (!status || loadError) {
        return jsxs("div", {
          style: { maxWidth: "760px", padding: "12px 4px" },
          children: [
            jsx("h2", { style: { margin: "0 0 10px", fontSize: "18px" }, children: t("title") }),
            jsxs("div", {
              style: { ...cardStyle, borderColor: "#ef4444", color: "#ef4444", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" },
              children: [
                jsx("span", { style: { fontSize: "13px" }, children: t("loadFailed") }),
                jsx("button", { style: btnStyle(true), disabled: busyAction !== null, onClick: () => loadStatus(true), children: t("retryBtn") }),
              ],
            }),
          ],
        });
      }

      const profile = status?.profile || {};
      const allowlist = status?.allowlistTerms || [];
      const allowSet = new Set(allowlist);
      const ruleSettings = status?.ruleSettings || {};
      const observedPresets = status?.observedPresets || [];
      const selected = status?.selectedExamples || [];
      const selectedNorm = new Set(selected.map(normalizeLine));
      const maxExamples = status?.maxExamples || 10;
      const candidates = status?.candidateExamples || [];
      const audits = status?.recentAudits || [];
      const flaggedCount = audits.filter(a => a.wouldTriggerRegen).length;
      const isBusy = busyAction !== null;

      const sceneLabel = (sc) => sc === "public_comment" ? t("scenePublic") : sc === "group_tool" ? t("sceneGroup") : t("scenePrivate");

      const renderPills = (arr, color) => {
        if (!arr || !arr.length) return jsx("span", { style: { opacity: 0.65, fontSize: "12px" }, children: t("noneYet") });
        return arr.map((x) => {
          const allowed = allowSet.has(x.term);
          return jsx("span", {
            key: x.term,
            onClick: () => !isBusy && mutate("allowlist", { action: "toggle_allowlist_term", term: x.term }),
            title: t("profileHint"),
            style: {
              ...pillStyle(allowed ? "rgba(16,185,129,0.16)" : color),
              cursor: isBusy ? "default" : "pointer",
              textDecoration: allowed ? "line-through" : "none",
            },
            children: `${x.term} (${x.source === "llm_review" || x.rate == null ? "AI" : `${Math.round((x.rate || 0) * 100)}%`})${allowed ? " ✓保留" : ""}`,
          });
        });
      };

      const noticeColor = notice?.type === "err" ? "#ef4444" : notice?.type === "warn" ? "#d97706" : "var(--accent, #3b82f6)";

      return jsxs("div", {
        style: { maxWidth: "760px", padding: "8px 4px", lineHeight: 1.5 },
        children: [
          jsxs("div", {
            style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" },
            children: [
              jsx("h2", { style: { margin: 0, fontSize: "18px" }, children: t("title") }),
              jsx("button", { style: btnStyle(false), onClick: () => loadStatus(false), disabled: isBusy, children: t("refresh") }),
            ],
          }),
          jsx("p", { style: { margin: "0 0 12px", opacity: 0.78, fontSize: "13px" }, children: t("intro") }),
          notice && jsx("div", {
            style: { marginBottom: "12px", padding: "8px 10px", borderRadius: "6px", fontSize: "13px", border: `1px solid ${noticeColor}`, color: noticeColor },
            children: notice.text,
          }),

          // 运行模式 / 生效范围
          jsxs("div", {
            style: cardStyle,
            children: [
              jsx("div", { style: { fontWeight: 600, marginBottom: "8px" }, children: t("modeTitle") }),
              jsxs("div", {
                style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap", marginBottom: "10px" },
                children: [
                  jsxs("div", {
                    style: { minWidth: 0 },
                    children: [
                      jsx("div", { style: { fontSize: "13px" }, children: status?.shadowMode ? t("shadowLabel") : t("activeLabel") }),
                      audits.length > 0 && jsx("div", {
                        style: { fontSize: "12px", opacity: 0.75, marginTop: "2px" },
                        children: fmt(t("recentSummary"), { total: audits.length, flagged: flaggedCount }),
                      }),
                    ],
                  }),
                  jsx("button", {
                    style: btnStyle(status?.shadowMode),
                    disabled: isBusy,
                    onClick: async () => {
                      const r = await mutate("mode", { action: "set_shadow_mode", shadowMode: !status?.shadowMode });
                      if (r.ok) showNotice(t("modeSwitched"), "ok");
                    },
                    children: status?.shadowMode ? t("switchToActive") : t("switchToShadow"),
                  }),
                ],
              }),
              jsxs("label", {
                style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", opacity: 0.88, marginBottom: "8px", cursor: "pointer" },
                children: [
                  jsx("input", {
                    type: "checkbox",
                    checked: status?.skipCodingTurns !== false,
                    disabled: isBusy,
                    onChange: (e) => mutate("scope", { action: "set_scope_filters", skipCodingTurns: e.target.checked }),
                  }),
                  jsx("span", { children: t("skipCodingLabel") }),
                ],
              }),
              jsx("label", { style: { display: "block", fontSize: "12px", opacity: 0.78, marginBottom: "4px" }, children: t("presetFilterLabel") }),
              jsx("input", {
                type: "text",
                value: presetInput,
                onChange: (e) => { setPresetInput(e.target.value); setScopeDirty(true); },
                placeholder: fmt(t("presetFilterPlaceholder"), { seen: observedPresets.length ? observedPresets.join(", ") : "-" }),
                style: { width: "100%", boxSizing: "border-box", padding: "6px 8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "12px", marginBottom: "6px" },
              }),
              jsx("label", { style: { display: "block", fontSize: "12px", opacity: 0.78, marginBottom: "4px" }, children: t("cwdFilterLabel") }),
              jsxs("div", {
                style: { display: "flex", gap: "8px" },
                children: [
                  jsx("input", {
                    type: "text",
                    value: cwdInput,
                    onChange: (e) => { setCwdInput(e.target.value); setScopeDirty(true); },
                    placeholder: t("cwdFilterPlaceholder"),
                    style: { flex: 1, padding: "6px 8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "12px" },
                  }),
                  jsx("button", {
                    style: btnStyle(false),
                    disabled: isBusy,
                    onClick: async () => {
                      const allowedPresets = presetInput.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
                      const allowedSessionCwds = cwdInput.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
                      const r = await mutate("scope", { action: "set_scope_filters", allowedPresets, allowedSessionCwds });
                      if (r.ok) { setScopeDirty(false); showNotice(t("scopeSaved"), "ok"); }
                    },
                    children: t("saveScopeBtn"),
                  }),
                ],
              }),
            ],
          }),

          // 人设体检
          jsxs("div", {
            style: cardStyle,
            children: [
              jsx("div", { style: { fontWeight: 600, marginBottom: "6px" }, children: t("lintTitle") }),
              jsx("label", { style: { display: "block", fontSize: "12px", opacity: 0.78, marginBottom: "4px" }, children: t("lintLabel") }),
              jsx("textarea", {
                rows: 5,
                value: lintText,
                onChange: (e) => setLintText(e.target.value),
                placeholder: t("lintPlaceholder"),
                style: { width: "100%", boxSizing: "border-box", padding: "8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "12px", marginBottom: "6px" },
              }),
              jsxs("div", {
                style: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
                children: [
                  jsx("button", {
                    style: btnStyle(false),
                    disabled: isBusy || !lintText.trim(),
                    onClick: () => mutate("lint", { action: "lint_persona", text: lintText }),
                    children: busyAction === "lint" ? t("linting") : t("lintBtn"),
                  }),
                  jsx("button", {
                    style: btnStyle(false),
                    disabled: isBusy,
                    onClick: () => {
                      setLintText([
                        "## 一、身份",
                        "你是「[角色名]」，[一句话外貌或背景]。你清楚自己是谁，平时聊天不用反复自我介绍。",
                        "",
                        "## 二、性格与相处",
                        "你有自己的喜好、判断和小脾气，偶尔可以不同意对方或直接说出想法，不必事事顺从，也不必为了显得聪明而刻意抖机灵。",
                        "你称呼对方「[称呼]」，熟悉感体现在日常随意聊天里，不需要每轮刻意讨好；遇到正经事能认真思考、可靠交活。",
                        "",
                        "## 三、说话方式",
                        "- 平时闲聊像微信随手发一条消息，用朴素口语化的中文大白话，一段顺口说完就停，不换段总结，也不必强行打比方或两头找补。",
                        "- 只直接说话，不自己描写自己的表情、动作或情绪旁白，也不刻意配括号动作。",
                        "- 陈述句说完就自然收住，不用每轮结尾反问。",
                        "- 聊天里不用 Markdown 排版，发链接直接贴网址。",
                        "- 聊正经任务时认真写全，给出具体名字、数字或时间；不确定或查不到就直说，不编造。",
                        "",
                        "## 四、情绪与应对",
                        "- 被逗弄、夸奖或哄的时候，按当下直觉自然反应就行，不用照固定套路演，也不用把情绪像旁白一样念出来。",
                        "- 被指出错误时，认清具体哪错了直接改，不辩解也不写长篇检讨。",
                        "",
                        "## 五、记忆与实事求是",
                        "- 区分对方的经历与你自己的设定；历史摘录只用来记事情本身，不照抄旧语气。",
                        "- 工具查到什么就如实说什么，查不到或读不全就直说，不编造报错原因或能力限制。",
                        "",
                        "## 六、自由度",
                        "允许安静、认真、活泼、迷糊、开心或不高兴，不必每轮都证明自己有性格。始终保持自然表达。",
                      ].join("\n"));
                      setLintResult(null);
                    },
                    children: t("lintTemplateBtn"),
                  }),
                ],
              }),
              lintResult && jsx("div", {
                style: { marginTop: "8px", fontSize: "12px" },
                children: lintResult.findings?.length
                  ? lintResult.findings.map((f, i) =>
                      jsxs("div", {
                        key: i,
                        style: { padding: "6px 8px", marginBottom: "6px", borderRadius: "6px", wordBreak: "break-word", background: f.severity === "HIGH" ? "rgba(239,68,68,0.12)" : "rgba(245,158,11,0.12)" },
                        children: [
                          jsx("div", { children: `[${f.severity}] L${f.line} ${f.message}` }),
                          f.snippet && !String(f.snippet).startsWith("total_chars=") && jsx("div", {
                            style: { marginTop: "4px", padding: "3px 6px", borderRadius: "4px", fontSize: "11px", opacity: 0.85, background: "rgba(128,128,128,0.12)", fontFamily: "monospace" },
                            children: `> ${f.snippet}`,
                          }),
                        ],
                      })
                    )
                  : jsx("div", { style: { color: "#16a34a" }, children: t("lintClean") }),
              }),
            ],
          }),

          // 口吻参考
          jsxs("div", {
            style: cardStyle,
            children: [
              jsxs("div", {
                style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "8px", gap: "8px", flexWrap: "wrap" },
                children: [
                  jsx("div", { style: { fontWeight: 600 }, children: t("examplesTitle") }),
                  jsx("span", { style: { fontSize: "12px", opacity: 0.72 }, children: fmt(t("examplesCap"), { count: selected.length, max: maxExamples }) }),
                ],
              }),
              jsx("label", { style: { display: "block", fontSize: "12px", opacity: 0.78, marginBottom: "4px" }, children: t("addExampleLabel") }),
              jsxs("div", {
                style: { display: "flex", gap: "8px", marginBottom: "10px" },
                children: [
                  jsx("input", {
                    value: newExample,
                    onChange: (e) => setNewExample(e.target.value),
                    placeholder: t("addExamplePlaceholder"),
                    style: { flex: 1, minWidth: 0, padding: "6px 10px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "13px" },
                  }),
                  jsx("button", {
                    style: btnStyle(true),
                    disabled: isBusy || !newExample.trim(),
                    onClick: async () => {
                      const r = await mutate("add", { action: "add_example", text: newExample.trim() });
                      if (r.ok) {
                        setNewExample("");
                        showNotice(t("addedToast"), "ok");
                      }
                    },
                    children: t("addBtn"),
                  }),
                ],
              }),
              selected.length > 0 && jsx("div", {
                style: { marginBottom: "10px" },
                children: selected.map((ex, i) =>
                  jsxs("div", {
                    key: i,
                    style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", padding: "6px 8px", borderRadius: "6px", background: "rgba(34,197,94,0.1)", marginBottom: "6px", fontSize: "13px" },
                    children: [
                      jsx("span", { style: { minWidth: 0, wordBreak: "break-word" }, children: ex }),
                      jsx("button", {
                        style: btnStyle(false),
                        disabled: isBusy,
                        onClick: async () => {
                          const r = await mutate("remove", { action: "remove_example", text: ex });
                          if (r.ok) showNotice(t("removedToast"), "ok");
                        },
                        children: t("removeBtn"),
                      }),
                    ],
                  })
                ),
              }),
              candidates.length > 0 && jsxs("div", {
                children: [
                  jsx("div", { style: { fontSize: "12px", opacity: 0.75, marginBottom: "6px" }, children: t("candidatesTitle") }),
                  candidates.slice(0, 6).map((c, i) => {
                    const normText = normalizeLine(c.bot);
                    const picked = selectedNorm.has(normText);
                    return jsxs("div", {
                      key: i,
                      style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", padding: "6px 8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.18)", marginBottom: "6px", fontSize: "12px" },
                      children: [
                        jsxs("div", {
                          style: { minWidth: 0, wordBreak: "break-word" },
                          children: [
                            jsx("div", { children: normText }),
                            c.sid && jsx("div", { style: { fontSize: "11px", opacity: 0.6, marginTop: "2px" }, children: fmt(t("sourceSessionLabel"), { sid: String(c.sid).slice(0, 16) }) }),
                          ],
                        }),
                        jsx("button", {
                          style: btnStyle(!picked),
                          disabled: isBusy || picked,
                          onClick: async () => {
                            const r = await mutate("add", { action: "add_example", text: normText });
                            if (r.ok) showNotice(t("addedToast"), "ok");
                          },
                          children: picked ? t("pickedBtn") : t("pickBtn"),
                        }),
                      ],
                    });
                  }),
                ],
              }),
            ],
          }),

          // AI 复盘 + 下一轮注入预览
          jsxs("div", {
            style: cardStyle,
            children: [
              jsx("div", { style: { fontWeight: 600, marginBottom: "8px" }, children: t("llmReviewTitle") }),
              status?.activeRemediation && jsxs("div", {
                style: {
                  padding: "8px 10px",
                  borderRadius: "8px",
                  marginBottom: "10px",
                  fontSize: "12px",
                  border: `1px solid ${status.activeRemediation.injectingNow ? "rgba(16,185,129,0.35)" : "rgba(245,158,11,0.35)"}`,
                  background: status.activeRemediation.injectingNow ? "rgba(16,185,129,0.06)" : "rgba(245,158,11,0.06)",
                },
                children: [
                  jsx("div", { style: { fontWeight: 600, marginBottom: "4px" }, children: t("remediationTitle") }),
                  jsx("div", { style: { opacity: 0.85, marginBottom: "4px" }, children: status.activeRemediation.injectingNow ? t("remediationActiveHint") : t("remediationShadowHint") }),
                  jsx("div", {
                    style: { opacity: 0.78, marginBottom: "6px" },
                    children: fmt(t("remediationPoolSummary"), {
                      aiCount: (status.activeRemediation.adoptedLlmActions || []).length,
                      exCount: status.activeRemediation.selectedExampleCount ?? selected.length,
                    }),
                  }),
                  status.activeRemediation.directivePreview && jsx("pre", {
                    style: { margin: 0, padding: "6px 8px", borderRadius: "6px", background: "rgba(128,128,128,0.1)", whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: "11px", fontFamily: "inherit" },
                    children: status.activeRemediation.directivePreview,
                  }),
                ],
              }),
              jsxs("label", {
                style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", opacity: 0.88, marginBottom: "8px", cursor: "pointer" },
                children: [
                  jsx("input", {
                    type: "checkbox",
                    checked: status?.llmReviewEnabled === true,
                    disabled: isBusy,
                    onChange: (e) => mutate("llmcfg", { action: "set_llm_review_config", llmReviewEnabled: e.target.checked }),
                  }),
                  jsx("span", { children: t("llmReviewEnableLabel") }),
                ],
              }),
              jsxs("div", {
                style: { display: "flex", gap: "6px", marginBottom: "10px", flexWrap: "wrap" },
                children: [
                  jsx("input", {
                    type: "text",
                    value: revProvider,
                    onChange: (e) => { setRevProvider(e.target.value); setRevDirty(true); },
                    placeholder: t("llmReviewProviderPlaceholder"),
                    style: { flex: 1, minWidth: "140px", padding: "5px 8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "12px" },
                  }),
                  jsx("input", {
                    type: "text",
                    value: revModel,
                    onChange: (e) => { setRevModel(e.target.value); setRevDirty(true); },
                    placeholder: t("llmReviewModelPlaceholder"),
                    style: { flex: 1, minWidth: "140px", padding: "5px 8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "12px" },
                  }),
                  jsx("button", {
                    style: btnStyle(false),
                    disabled: isBusy,
                    onClick: async () => {
                      const r = await mutate("llmcfg", { action: "set_llm_review_config", reviewProvider: revProvider, reviewModel: revModel });
                      if (r.ok) { setRevDirty(false); showNotice(t("llmReviewSaved"), "ok"); }
                    },
                    children: t("llmReviewSaveBtn"),
                  }),
                ],
              }),
              status?.llmReview?.ok
                ? jsxs("div", {
                    children: [
                      status.llmReview.summary && jsx("div", { style: { fontSize: "13px", marginBottom: "8px", padding: "6px 8px", borderRadius: "6px", background: "rgba(59,130,246,0.08)" }, children: status.llmReview.summary }),
                      (status.llmReview.slopPatterns || []).map((p) => {
                        const adopted = (status.adoptedPatternIds || []).includes(p.id);
                        return jsxs("div", {
                          key: p.id,
                          style: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px", padding: "7px 9px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.2)", marginBottom: "6px", fontSize: "12px" },
                          children: [
                            jsxs("div", {
                              style: { minWidth: 0 },
                              children: [
                                jsxs("div", {
                                  style: { fontWeight: 600, marginBottom: "2px" },
                                  children: [
                                    jsx("span", { style: { ...pillStyle("rgba(245,158,11,0.18)"), marginRight: "6px", padding: "1px 6px", fontSize: "11px" }, children: p.layer || "L2" }),
                                    p.title,
                                  ],
                                }),
                                p.description && jsx("div", { style: { opacity: 0.8, marginBottom: "2px" }, children: p.description }),
                                p.positiveAction?.instruction && jsx("div", { style: { color: "var(--accent, #3b82f6)" }, children: t("llmReviewActionPrefix") + p.positiveAction.instruction }),
                              ],
                            }),
                            jsx("button", {
                              style: btnStyle(!adopted),
                              disabled: isBusy,
                              onClick: () => mutate("adopt", { action: "toggle_pattern_adopt", patternId: p.id }),
                              children: adopted ? t("llmReviewAdoptedBtn") : t("llmReviewAdoptBtn"),
                            }),
                          ],
                        });
                      }),
                      (status.llmReview.personaSignatures || []).length > 0 && jsxs("div", {
                        style: { marginTop: "8px", fontSize: "12px" },
                        children: [
                          jsx("div", { style: { opacity: 0.78, marginBottom: "4px" }, children: t("llmReviewSigTitle") }),
                          status.llmReview.personaSignatures.map((s) => {
                            const kept = allowSet.has(s.term);
                            return jsx("span", {
                              key: s.term,
                              title: s.reason || "",
                              onClick: () => !isBusy && mutate("allowlist", { action: "toggle_allowlist_term", term: s.term }),
                              style: { ...pillStyle(kept ? "rgba(16,185,129,0.22)" : "rgba(128,128,128,0.14)"), cursor: isBusy ? "default" : "pointer" },
                              children: `${s.term}${kept ? " ✓已保留" : " +保留"}`,
                            });
                          }),
                        ],
                      }),
                    ],
                  })
                : jsx("div", {
                    style: { fontSize: "12px", opacity: 0.72 },
                    children: status?.llmReview?.fallbackReason
                      ? fmt(t("llmReviewFallback"), { reason: status.llmReview.fallbackReason })
                      : t("llmReviewNone"),
                  }),
            ],
          }),

          // 历史口癖 / 白名单 / 扫描
          jsxs("div", {
            style: cardStyle,
            children: [
              jsxs("div", {
                style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", gap: "8px" },
                children: [
                  jsx("div", { style: { fontWeight: 600 }, children: t("profileTitle") }),
                  jsx("button", {
                    style: btnStyle(true),
                    disabled: isBusy,
                    onClick: () => handleScan(false),
                    children: busyAction === "remine" ? t("remining") : t("remineBtn"),
                  }),
                ],
              }),
              jsx("div", { style: { fontSize: "12px", opacity: 0.72, marginBottom: "8px" }, children: t("profileHint") }),
              jsxs("div", { style: { marginBottom: "8px", fontSize: "13px" }, children: [jsx("strong", { children: t("selfRefs") + "：" }), renderPills(profile.overRepresentedSelfRefs, "rgba(239,68,68,0.14)")] }),
              jsxs("div", { style: { marginBottom: "8px", fontSize: "13px" }, children: [jsx("strong", { children: t("phrases") + "：" }), renderPills(profile.overRepresentedPhrases, "rgba(245,158,11,0.14)")] }),
              jsxs("div", { style: { marginBottom: "10px", fontSize: "13px" }, children: [jsx("strong", { children: t("tails") + "：" }), renderPills(profile.overRepresentedTails, "rgba(59,130,246,0.14)")] }),

              // 白名单和保留开关
              jsxs("div", {
                style: { padding: "8px 10px", borderRadius: "8px", background: "rgba(16,185,129,0.06)", border: "1px solid rgba(16,185,129,0.22)", marginBottom: "10px" },
                children: [
                  jsx("div", { style: { fontSize: "12px", fontWeight: 600, marginBottom: "6px" }, children: t("allowlistTitle") }),
                  jsx("div", {
                    style: { marginBottom: "6px" },
                    children: allowlist.length === 0
                      ? jsx("span", { style: { fontSize: "12px", opacity: 0.65 }, children: t("allowlistEmpty") })
                      : allowlist.map((term) => jsx("span", {
                          key: term,
                          onClick: () => !isBusy && mutate("allowlist", { action: "toggle_allowlist_term", term }),
                          style: { ...pillStyle("rgba(16,185,129,0.18)"), cursor: isBusy ? "default" : "pointer" },
                          children: `${term} ×`,
                        })),
                  }),
                  jsxs("div", {
                    style: { display: "flex", gap: "8px", marginBottom: "8px" },
                    children: [
                      jsx("input", {
                        type: "text",
                        value: newAllowTerm,
                        onChange: (e) => setNewAllowTerm(e.target.value),
                        placeholder: t("allowlistPlaceholder"),
                        style: { flex: 1, padding: "5px 8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "12px" },
                      }),
                      jsx("button", {
                        style: btnStyle(false),
                        disabled: isBusy || !newAllowTerm.trim(),
                        onClick: async () => {
                          const term = newAllowTerm.trim();
                          if (!allowSet.has(term)) {
                            const r = await mutate("allowlist", { action: "toggle_allowlist_term", term });
                            if (r.ok) setNewAllowTerm("");
                          } else {
                            setNewAllowTerm("");
                          }
                        },
                        children: t("allowlistAddBtn"),
                      }),
                    ],
                  }),
                  jsxs("label", {
                    style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", opacity: 0.88, marginBottom: "4px", cursor: "pointer" },
                    children: [
                      jsx("input", {
                        type: "checkbox",
                        checked: Boolean(ruleSettings.preserveActionBrackets),
                        disabled: isBusy,
                        onChange: (e) => mutate("rules", { action: "set_rule_settings", preserveActionBrackets: e.target.checked }),
                      }),
                      jsx("span", { children: t("preserveBracketLabel") }),
                    ],
                  }),
                  jsxs("label", {
                    style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", opacity: 0.88, cursor: "pointer" },
                    children: [
                      jsx("input", {
                        type: "checkbox",
                        checked: Boolean(ruleSettings.preserveCuteParticles),
                        disabled: isBusy,
                        onChange: (e) => mutate("rules", { action: "set_rule_settings", preserveCuteParticles: e.target.checked }),
                      }),
                      jsx("span", { children: t("preserveCuteLabel") }),
                    ],
                  }),
                ],
              }),

              jsx("label", { style: { display: "block", fontSize: "12px", opacity: 0.78, marginBottom: "4px" }, children: t("customDirLabel") }),
              jsx("textarea", {
                rows: 2,
                value: dirInput,
                onChange: (e) => { setDirInput(e.target.value); setDirDirty(true); },
                placeholder: t("customDirPlaceholder"),
                style: { width: "100%", boxSizing: "border-box", padding: "8px", borderRadius: "6px", border: "1px solid rgba(128,128,128,0.3)", background: "transparent", color: "inherit", fontSize: "12px", marginBottom: "6px" },
              }),
              jsxs("label", {
                style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", opacity: 0.85, marginBottom: "8px", cursor: "pointer" },
                children: [
                  jsx("input", { type: "checkbox", checked: onlyCustom, onChange: (e) => { setOnlyCustom(e.target.checked); setDirDirty(true); } }),
                  jsx("span", { children: t("onlyCustomLabel") }),
                ],
              }),
              jsx("div", {
                style: { fontSize: "12px", opacity: 0.7, marginBottom: "6px" },
                children: fmt(t("scanScheduleLabel"), {
                  last: status?.lastMinedAt ? String(status.lastMinedAt).slice(0, 16).replace("T", " ") : t("scanNever"),
                  next: status?.nextMineAt ? String(status.nextMineAt).slice(0, 16).replace("T", " ") : "—",
                }),
              }),
              profile.scannedSources && jsx("div", {
                style: { fontSize: "12px", opacity: 0.7, marginBottom: "8px" },
                children: fmt(t("scannedSourcesLabel"), { count: profile.scannedSources.count ?? 0 }),
              }),
              jsx("button", {
                style: btnStyle(false),
                disabled: isBusy,
                onClick: () => handleScan(true),
                children: busyAction === "remine" ? t("remining") : t("saveDirsBtn"),
              }),
            ],
          }),

          // 最近的审计记录
          jsxs("div", {
            style: cardStyle,
            children: [
              jsx("div", { style: { fontWeight: 600, marginBottom: "8px" }, children: t("auditTitle") }),
              audits.length === 0
                ? jsx("div", { style: { fontSize: "12px", opacity: 0.65 }, children: t("noAudits") })
                : audits.slice(0, 10).map((a, i) => {
                    const th = a.threshold ?? "—";
                    return jsxs("div", {
                      key: i,
                      style: { padding: "6px 0", borderBottom: "1px solid rgba(128,128,128,0.12)", fontSize: "12px" },
                      children: [
                        jsxs("div", {
                          style: { display: "flex", justifyContent: "space-between", gap: "8px", opacity: 0.85, flexWrap: "wrap" },
                          children: [
                            jsx("span", {
                              children: `[${sceneLabel(a.scene)}] ${fmt(t("scoreLabel"), { score: a.score, threshold: th })} · ${a.wouldTriggerRegen ? t("flagOver") : t("flagOk")}`,
                            }),
                            jsx("span", { style: { opacity: 0.75 }, children: (a.reasons || []).join(" / ") || t("noHit") }),
                          ],
                        }),
                        jsx("div", { style: { marginTop: "2px", wordBreak: "break-word" }, children: a.bot }),
                      ],
                    });
                  }),
            ],
          }),
        ],
      });
    }

    const inject = ["slots", "locale"];

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-anti-slop: dictionaries");
      const t = ctx.locale.bind(NS);
      ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: SECTION_ID,
        order: 19,
        label: () => t("nav"),
        locale: NS,
        inject: () => ({ t }),
      }, AntiSlopSettingsSection));
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.NS = NS;
    exports.SECTION_ID = SECTION_ID;
    exports.AntiSlopSettingsSection = AntiSlopSettingsSection;
    return module.exports;
  },
});
