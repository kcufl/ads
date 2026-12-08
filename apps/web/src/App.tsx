import { useEffect, useMemo, useState } from "react";
import type {
  ArtifactRecord,
  ChatMessageRecord,
  ExecutionModeOptionMeta,
  ExecutionPlan,
  OfficeLayoutV1,
  OfficeLiveOverlayState,
  OrderEventRecord,
  OrderFlowNode,
  OrderRecord,
  OrderTrackType,
  PreflightReport,
  ProjectType,
  ProjectTypeProfile,
  RepoLayout,
  RoleCatalogDefinition,
  StaffRecord,
  WorkspaceRecord
} from "@ads/shared-types";
import { bridgeApi } from "./api/client";
import { OfficeDecorateModal } from "./components/OfficeDecorateModal";
import { OfficeSceneView } from "./components/OfficeSceneView";
import { OrderHistoryDrawer } from "./components/OrderHistoryDrawer";
import { OrderResultSummaryCard, type LiveLogEntry } from "./components/OrderResultSummaryCard";
import { ReviewArtifactModal } from "./components/ReviewArtifactModal";
import { StaffManageModal } from "./components/StaffManageModal";
import { getOrderStatusVisual } from "./utils/orderStatusStyle";
import ko from "./i18n/ko.json";

function formatElapsed(startedAt?: string, finishedAt?: string): string {
  if (!startedAt) return "00:00";
  const end = finishedAt ? Date.parse(finishedAt) : Date.now();
  const sec = Math.max(0, Math.floor((end - Date.parse(startedAt)) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function App() {
  const [authed, setAuthed] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [authError, setAuthError] = useState("");

  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [roles, setRoles] = useState<RoleCatalogDefinition[]>([]);
  const [projectTypes, setProjectTypes] = useState<ProjectTypeProfile[]>([]);
  const [execModes, setExecModes] = useState<ExecutionModeOptionMeta[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [activeWsId, setActiveWsId] = useState<string>("");

  const [staff, setStaff] = useState<StaffRecord[]>([]);
  const [layout, setLayout] = useState<OfficeLayoutV1 | null>(null);
  const [live, setLive] = useState<OfficeLiveOverlayState | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [recentEvents, setRecentEvents] = useState<OrderEventRecord[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>("");
  const [selectedNodeId, setSelectedNodeId] = useState<string>("");
  const [flowNodes, setFlowNodes] = useState<OrderFlowNode[]>([]);
  const [orderArtifacts, setOrderArtifacts] = useState<ArtifactRecord[]>([]);
  const [liveLogs, setLiveLogs] = useState<LiveLogEntry[]>([]);

  const [chatStaffId, setChatStaffId] = useState<string>("");
  const [chatMessages, setChatMessages] = useState<ChatMessageRecord[]>([]);
  const [chatTitle, setChatTitle] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState("");

  const [showWsModal, setShowWsModal] = useState(false);
  const [showStaffModal, setShowStaffModal] = useState(false);
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [showRevisionModal, setShowRevisionModal] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [showDecorateModal, setShowDecorateModal] = useState(false);
  const [rightTab, setRightTab] = useState<"orders" | "events" | "preflight">("orders");

  // Forms
  const [editingWsId, setEditingWsId] = useState<string | null>(null);
  const [wsName, setWsName] = useState("");
  const [wsRepoPath, setWsRepoPath] = useState("");
  const [wsBranch, setWsBranch] = useState("main");
  const [wsProjectType, setWsProjectType] = useState<ProjectType>("UNITY_GAME");
  const [wsRepoLayout, setWsRepoLayout] = useState<RepoLayout>("SINGLE");
  const [wsCapacity, setWsCapacity] = useState<4 | 6 | 8>(6);
  const [wsRequirePlanApproval, setWsRequirePlanApproval] = useState(true);
  const [wsError, setWsError] = useState("");

  const [orderTrack, setOrderTrack] = useState<OrderTrackType>("DEV");
  const [orderTitle, setOrderTitle] = useState("");
  const [orderInstruction, setOrderInstruction] = useState("");
  const [orderError, setOrderError] = useState("");
  const [orderSubmitting, setOrderSubmitting] = useState(false);
  const [previewPlan, setPreviewPlan] = useState<ExecutionPlan | null>(null);
  const [chipOverrides, setChipOverrides] = useState<Record<string, boolean>>({});
  const [selectedPackages, setSelectedPackages] = useState<string[]>([]);

  const [revTargetNodeId, setRevTargetNodeId] = useState("");
  const [revFeedback, setRevFeedback] = useState("");
  const [, setTick] = useState(0);

  // 1. Bootstrap auth (#token=...)
  useEffect(() => {
    const hash = window.location.hash;
    const match = /token=([a-f0-9]+)/i.exec(hash);
    if (match) {
      bridgeApi
        .exchangeBootstrapToken(match[1])
        .then(() => {
          window.history.replaceState(null, "", window.location.pathname);
          setAuthed(true);
        })
        .catch(() => {
          bridgeApi
            .checkSession()
            .then(() => setAuthed(true))
            .catch(() => setAuthError("토큰이 만료되었거나 올바르지 않습니다."));
        });
    } else {
      bridgeApi
        .checkSession()
        .then(() => setAuthed(true))
        .catch(() => setAuthed(false));
    }
  }, []);

  // 2. Initial data load
  useEffect(() => {
    if (!authed) return;
    Promise.all([bridgeApi.getPreflight(), bridgeApi.getRoles(), bridgeApi.listWorkspaces()]).then(
      ([pf, rl, wsRes]) => {
        setPreflight(pf);
        setRoles(rl.roles);
        setProjectTypes(rl.projectTypes);
        setExecModes(rl.executionModes);
        setWorkspaces(wsRes.workspaces);
        if (wsRes.workspaces[0]) setActiveWsId(wsRes.workspaces[0].id);
      }
    );
  }, [authed]);

  // 3. Load active workspace & WS subscription
  const refreshWorkspace = async (wsId: string) => {
    if (!wsId) return;
    const [off, lv, ord, chat] = await Promise.all([
      bridgeApi.getOffice(wsId),
      bridgeApi.getLive(wsId),
      bridgeApi.listOrders(wsId),
      bridgeApi.listChat(wsId)
    ]);
    setStaff(off.staff);
    setLayout(off.layout);
    setLive(lv);
    setOrders(ord.orders);
    setRecentEvents(ord.recentEvents);
    setChatMessages(chat.messages);
    void bridgeApi.getPreflight(off.workspace.projectType).then(setPreflight);
    const activeOrdId = lv.activeOrder?.orderId ?? ord.orders[0]?.id ?? "";
    setSelectedOrderId(activeOrdId);
    if (activeOrdId) {
      const fl = await bridgeApi.getOrderFlow(wsId, activeOrdId);
      setFlowNodes(fl.nodes);
      setOrderArtifacts(fl.artifacts);
    } else {
      setFlowNodes([]);
      setOrderArtifacts([]);
    }
  };

  useEffect(() => {
    if (!authed || !activeWsId) return;
    void refreshWorkspace(activeWsId);

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type: string;
          workspaceId: string;
          state?: OfficeLiveOverlayState;
          message?: ChatMessageRecord;
          orderId?: string;
          roleTitle?: string;
          line?: string;
          at?: string;
        };
        if (msg.type === "OFFICE_LIVE_UPDATED" && msg.workspaceId === activeWsId && msg.state) {
          setLive(msg.state);
          void bridgeApi.listOrders(activeWsId).then((res) => {
            setOrders(res.orders);
            setRecentEvents(res.recentEvents);
          });
          if (msg.state.activeOrder?.orderId) {
            void bridgeApi
              .getOrderFlow(activeWsId, msg.state.activeOrder.orderId)
              .then((fl) => {
                setFlowNodes(fl.nodes);
                setOrderArtifacts(fl.artifacts);
              });
          }
        } else if (msg.type === "LOG_LINE" && msg.workspaceId === activeWsId && msg.orderId && msg.line) {
          setLiveLogs((prev) => [
            ...prev.slice(-199),
            {
              at: msg.at ?? new Date().toISOString(),
              orderId: msg.orderId!,
              roleTitle: msg.roleTitle ?? "AGENT",
              line: msg.line!
            }
          ]);
        } else if (msg.type === "CHAT_MESSAGE" && msg.workspaceId === activeWsId && msg.message) {
          setChatMessages((prev) =>
            prev.some((m) => m.id === msg.message!.id) ? prev : [...prev, msg.message!]
          );
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, [authed, activeWsId]);

  // Timer tick for elapsed display
  useEffect(() => {
    if (!live?.activeOrder || live.activeOrder.finishedAt) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [live?.activeOrder]);

  // Preview plan when order modal opens
  useEffect(() => {
    if (!showOrderModal || !activeWsId) return;
    void bridgeApi
      .previewPlan(activeWsId, { track: orderTrack, nodeOverrides: chipOverrides })
      .then((res) => setPreviewPlan(res.plan));
  }, [showOrderModal, activeWsId, orderTrack, chipOverrides]);

  const activeStaff = useMemo(() => staff.filter((s) => s.state === "ACTIVE"), [staff]);
  const activeWs = useMemo(() => workspaces.find((w) => w.id === activeWsId), [workspaces, activeWsId]);

  if (!authed) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#fffaf4] border border-[#e4d3bf] rounded-2xl p-6 shadow-sm">
          <h1 className="text-xl font-bold mb-2">🏢 {ko.appTitle}</h1>
          <p className="text-sm text-[#8a7560] mb-4">
            브릿지 콘솔에 출력된 1회용 부트스트랩 토큰을 입력하거나 접속 URL로 열어주세요.
          </p>
          <input
            aria-label="부트스트랩 토큰"
            className="w-full border border-[#e4d3bf] rounded-lg px-3 py-2 bg-white mb-3 text-sm"
            placeholder="콘솔의 token=... 값 입력"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
          />
          {authError && <p className="text-xs text-red-600 mb-2">{authError}</p>}
          <button
            className="w-full bg-[#2f7fd6] text-white font-semibold py-2 rounded-lg"
            onClick={() => {
              setAuthError("");
              bridgeApi
                .exchangeBootstrapToken(tokenInput.trim())
                .then(() => setAuthed(true))
                .catch(() => setAuthError("토큰 교환 실패 — 브릿지 콘솔의 최신 토큰을 확인하세요."));
            }}
          >
            세션 연결
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Kairosoft Game HUD + Inline Project Switcher */}
      <header className="kairo-topbar flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-white">
        <div className="flex flex-wrap items-center gap-2">
          <span className="kairo-text-stroke font-black text-lg tracking-tight mr-1">
            🏢 AI Dev Story
          </span>
          {workspaces.map((ws) => (
            <div
              key={ws.id}
              className={`flex items-center rounded-lg border-2 overflow-hidden text-xs font-bold ${
                ws.id === activeWsId
                  ? "bg-[#ffe066] border-[#7c4a03] text-[#3b2200] shadow-[0_2px_0_#6b3f02]"
                  : "bg-[#143d60]/75 border-white/40 text-white hover:bg-[#143d60]"
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveWsId(ws.id)}
                aria-current={ws.id === activeWsId ? "true" : undefined}
                className="px-2.5 py-1 flex items-center gap-1"
              >
                <span>
                  {ws.projectType === "MONOREPO_FULLSTACK"
                    ? "🧩"
                    : ws.projectType === "WEB_APP"
                      ? "🖥️"
                      : ws.projectType === "GENERAL_APP"
                        ? "⚙️"
                        : "🎮"}
                </span>
                <span>{ws.name}</span>
              </button>
              <button
                type="button"
                title="프로젝트 설정 수정"
                aria-label={`${ws.name} 설정 수정`}
                onClick={() => {
                  setEditingWsId(ws.id);
                  setWsName(ws.name);
                  setWsRepoPath(ws.repoPath);
                  setWsBranch(ws.targetBranch);
                  setWsProjectType(ws.projectType);
                  setWsRepoLayout(ws.repoLayout);
                  setWsCapacity(ws.roomCapacity);
                  setWsRequirePlanApproval(ws.requirePlanApproval);
                  setWsError("");
                  setShowWsModal(true);
                }}
                className="px-1.5 py-1 border-l border-black/15 hover:bg-black/10 text-[11px]"
              >
                ⚙️
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => {
              setEditingWsId(null);
              setWsName("");
              setWsRepoPath("");
              setWsBranch("main");
              setWsProjectType("UNITY_GAME");
              setWsRepoLayout("SINGLE");
              setWsCapacity(6);
              setWsRequirePlanApproval(true);
              setWsError("");
              setShowWsModal(true);
            }}
            className="px-2.5 py-1 rounded-lg border-2 border-dashed border-white/75 bg-white/15 hover:bg-white/25 text-white text-xs font-extrabold"
          >
            + 프로젝트
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs font-extrabold">
          <button
            type="button"
            onClick={() => setRightTab("preflight")}
            className="bg-[#143d60]/80 border border-white/50 rounded-lg px-2.5 py-1 hover:bg-[#143d60]"
          >
            {preflight?.ok ? "✅ 환경 정상" : "⚠️ 환경 점검"}
          </button>
          <span className="bg-[#143d60]/80 border border-white/50 rounded-lg px-2.5 py-1">
            대기열 {live?.queuedOrderCount ?? 0}건
          </span>
          <span className="bg-[#ffe066] text-[#3b2200] border-2 border-[#7c4a03] rounded-lg px-2 py-0.5">
            v3.9
          </span>
        </div>
      </header>

      {/* Main Balanced 2-Column Workspace (Wide Office+Logs Left | Chat+Orders Right) */}
      <main className="flex-1 grid grid-cols-1 xl:grid-cols-[1fr_410px] gap-3 p-3">
        {/* Left Main: Wide Kairosoft Pixel-Art Office + Flow Tracker + Live Logs */}
        <section className="flex flex-col gap-3 min-w-0">
          <div className="kairo-panel p-2.5">
            <OfficeSceneView
              workspace={activeWs}
              activeStaff={activeStaff}
              live={live}
              elapsedText={formatElapsed(live?.activeOrder?.startedAt, live?.activeOrder?.finishedAt)}
              onAddStaff={() => setShowStaffModal(true)}
              onApprovePlan={() => {
                if (activeWsId && live?.pmApprovalGate) {
                  void bridgeApi
                    .approvePlan(activeWsId, live.pmApprovalGate.orderId, live.pmApprovalGate.expectedRevision)
                    .then(() => refreshWorkspace(activeWsId));
                }
              }}
              onApproveMerge={() => {
                if (activeWsId && live?.pmApprovalGate) {
                  void bridgeApi
                    .approveMerge(activeWsId, live.pmApprovalGate.orderId, live.pmApprovalGate.expectedRevision)
                    .then(() => refreshWorkspace(activeWsId));
                }
              }}
              onOpenRevision={() => {
                setRevTargetNodeId(live?.pmApprovalGate?.revisionTargetNodes[0]?.nodeId ?? "");
                setShowRevisionModal(true);
              }}
              onReject={() => {
                if (activeWsId && live?.pmApprovalGate) {
                  void bridgeApi
                    .rejectOrder(activeWsId, live.pmApprovalGate.orderId, live.pmApprovalGate.expectedRevision)
                    .then(() => refreshWorkspace(activeWsId));
                }
              }}
              onResumeHold={() => {
                if (activeWsId && live?.pmApprovalGate) {
                  void bridgeApi
                    .resumeOrder(activeWsId, live.pmApprovalGate.orderId, live.pmApprovalGate.expectedRevision)
                    .then(() => refreshWorkspace(activeWsId));
                }
              }}
              onOpenReviewModal={() => setShowReviewModal(true)}
            />

            {/* Live Failure Banner */}
            <div role="status" aria-live="polite" className="mt-2">
              {live?.failure && activeWsId && (
                <div className="bg-[#fde8e8] border-2 border-[#d64545] rounded-xl px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                  <span>
                    ❌ 실패 · <b>{live.failure.errorCode}</b> · {live.failure.oneLine}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      className="px-2.5 py-1 bg-white border-2 border-[#d64545] rounded-lg font-bold text-[#991b1b]"
                      onClick={() => {
                        const ord = orders.find((o) => o.id === live.failure?.orderId);
                        if (ord) {
                          void bridgeApi
                            .retryOrder(activeWsId, ord.id, ord.statusRevision)
                            .then(() => refreshWorkspace(activeWsId));
                        }
                      }}
                    >
                      🔁 실패 단계부터 재시도
                    </button>
                    <button
                      className="px-2.5 py-1 bg-[#dc2626] text-white border-2 border-[#991b1b] rounded-lg font-bold"
                      onClick={() => {
                        const ord = orders.find((o) => o.id === live.failure?.orderId);
                        if (ord && window.confirm(`${ord.id} 오더를 취소할까요?`)) {
                          void bridgeApi
                            .cancelOrder(activeWsId, ord.id, ord.statusRevision)
                            .then(() => refreshWorkspace(activeWsId));
                        }
                      }}
                    >
                      🚫 취소
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Action Buttons Row */}
            <div className="flex flex-wrap gap-2 mt-2.5">
              <button
                onClick={() => setShowStaffModal(true)}
                disabled={!activeWsId}
                className="kairo-btn px-3 py-1.5 text-xs"
              >
                👥 직원 관리
              </button>
              <button
                onClick={() => setShowOrderModal(true)}
                disabled={!activeWsId}
                className="kairo-btn-primary px-3.5 py-1.5 text-xs"
              >
                📋 + 오더 지시
              </button>
              <button
                onClick={() => setShowHistoryDrawer(true)}
                disabled={!activeWsId}
                className="kairo-btn px-3 py-1.5 text-xs"
              >
                📜 오더 이력
              </button>
              <button
                onClick={() => setShowReviewModal(true)}
                disabled={!activeWsId || !selectedOrderId}
                className="kairo-btn px-3 py-1.5 text-xs"
              >
                🎬 결과·영상 검수
              </button>
              <button
                onClick={() => setShowDecorateModal(true)}
                disabled={!activeWsId || !layout}
                className="kairo-btn px-3 py-1.5 text-xs"
              >
                🪑 사무실 꾸미기
              </button>
              <button
                disabled
                title="개발 전 · 차후 업데이트 예정"
                className="px-3 py-1.5 rounded-xl border-2 border-dashed border-[#a6c2d6] bg-[#ebf4fa] text-[#6d8ba3] text-xs cursor-not-allowed"
              >
                {ko.parallelDisabled}
              </button>
            </div>
          </div>

          {/* Wide Flow Tracker + Live Logs Console */}
          <div className="kairo-panel p-3">
            <h2 className="text-xs font-extrabold text-[#1d4f7a] mb-2">
              🔎 실행 플로우 &amp; 실시간 로그 {selectedOrderId ? `(${selectedOrderId})` : ""}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5 text-xs" role="list">
              {flowNodes.length === 0 ? (
                <span className="text-[#546e84]">진행 중이거나 선택된 오더가 없습니다.</span>
              ) : (
                flowNodes.map((n, idx) => (
                  <div key={n.nodeId} className="flex items-center gap-1.5" role="listitem">
                    {idx > 0 && <span aria-hidden="true" className="text-[#2c5577] font-bold">➔</span>}
                    <button
                      onClick={() => setSelectedNodeId((prev) => (prev === n.nodeId ? "" : n.nodeId))}
                      className={`px-2 py-1 rounded-lg border-2 bg-white font-bold ${
                        selectedNodeId === n.nodeId ? "ring-2 ring-[#f59e0b]" : ""
                      } ${
                        n.status === "DONE"
                          ? "border-[#16a34a] text-[#14532d]"
                          : n.status === "RUNNING"
                            ? "border-[#2563eb] text-[#1e3a8a]"
                            : n.status === "WAITING_PM"
                              ? "border-[#d97706] text-[#78350f]"
                              : n.status === "FAILED"
                                ? "border-[#dc2626] text-[#7f1d1d]"
                                : "border-dashed border-[#9fb8cc] text-[#64748b]"
                      }`}
                    >
                      {n.roleId} #{n.attempt} ({n.status})
                    </button>
                  </div>
                ))
              )}
            </div>
            {(() => {
              const selOrd = orders.find((o) => o.id === selectedOrderId);
              if (!selOrd) return null;
              const selNode = flowNodes.find((n) => n.nodeId === selectedNodeId) ?? null;
              return (
                <OrderResultSummaryCard
                  workspaceId={activeWsId}
                  order={selOrd}
                  selectedNode={selNode}
                  artifacts={orderArtifacts}
                  liveLogs={liveLogs}
                />
              );
            })()}
          </div>
        </section>

        {/* Right Column: PM Chat/Order Box + Tabbed Orders / Events / Preflight */}
        <aside className="flex flex-col gap-3 min-w-0">
          <div className="kairo-panel p-3 flex flex-col">
            <h2 className="text-xs font-extrabold text-[#1d4f7a] mb-2">💬 PM 지시 &amp; 대화</h2>
            <select
              aria-label="대화 상대"
              className="border-2 border-[#b7d3e6] rounded-lg px-2 py-1 text-xs bg-white mb-2"
              value={chatStaffId}
              onChange={(e) => setChatStaffId(e.target.value)}
            >
              <option value="">전체 (DEV 트랙) / 담당자 선택 (DIRECT 단독)</option>
              {activeStaff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.roleId})
                </option>
              ))}
            </select>
            <div className="h-40 overflow-auto bg-[#e9f3fa] border border-[#c2dced] rounded-xl p-2 text-xs space-y-2">
              {chatMessages.length === 0 ? (
                <div className="text-[#64829c] text-center py-6">
                  담당자에게 질문하거나 바로 오더를 지시하세요.
                </div>
              ) : (
                chatMessages.map((m) => (
                  <div key={m.id} className="bg-white border border-[#cfe3f0] rounded-lg p-1.5">
                    <b>{m.role === "PM" ? "PD" : "에이전트"}</b>: {m.body}
                    {m.role === "PM" && !m.convertedOrderId && activeWsId && (
                      <button
                        className="ml-2 text-[10px] underline text-[#2563eb] font-bold"
                        onClick={() =>
                          bridgeApi
                            .chatToOrder(activeWsId, m.id)
                            .then(() => refreshWorkspace(activeWsId))
                        }
                      >
                        [오더로 만들기]
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
            <input
              aria-label="오더 제목 (선택)"
              className="mt-2 border-2 border-[#b7d3e6] rounded-xl px-2.5 py-1.5 text-xs bg-white"
              placeholder="오더 제목 (선택 · 비우면 내용 첫 줄 사용)"
              value={chatTitle}
              onChange={(e) => setChatTitle(e.target.value)}
            />
            <textarea
              aria-label="업무 지시 또는 질문"
              className="mt-1.5 border-2 border-[#b7d3e6] rounded-xl p-2 text-xs bg-white h-16"
              placeholder="업무 지시 또는 질문 내용 입력..."
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
            />
            {chatError && <div className="mt-1 text-[11px] text-red-600 font-semibold">{chatError}</div>}
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={!activeWsId || !chatInput.trim() || chatSending}
                className="py-1.5 rounded-xl bg-[#2e9d62] text-white text-xs font-bold disabled:opacity-50"
                onClick={() => {
                  if (!activeWsId || !chatInput.trim()) return;
                  setChatError("");
                  setChatSending(true);
                  void bridgeApi
                    .sendChat(activeWsId, chatStaffId || undefined, chatInput.trim())
                    .then(() => {
                      setChatInput("");
                      return refreshWorkspace(activeWsId);
                    })
                    .catch((err) => {
                      const msg = err instanceof Error ? err.message : "전송 실패";
                      setChatError(`전송 오류: ${msg}`);
                      if (msg === "UNAUTHORIZED") setAuthed(false);
                    })
                    .finally(() => setChatSending(false));
                }}
              >
                {chatSending ? "대기 중..." : "💬 질문 보내기"}
              </button>
              <button
                type="button"
                disabled={!activeWsId || !chatInput.trim() || chatSending}
                className="py-1.5 rounded-xl bg-[#2f7fd6] text-white text-xs font-bold disabled:opacity-50"
                onClick={() => {
                  if (!activeWsId || !chatInput.trim()) return;
                  const text = chatInput.trim();
                  const title = chatTitle.trim() || text.split(/\r?\n/)[0].slice(0, 50);
                  setChatError("");
                  setChatSending(true);
                  void bridgeApi
                    .createOrder(activeWsId, {
                      title,
                      instruction: text,
                      track: chatStaffId ? "DIRECT" : "DEV",
                      directStaffId: chatStaffId || undefined
                    })
                    .then(() => {
                      setChatTitle("");
                      setChatInput("");
                      return refreshWorkspace(activeWsId);
                    })
                    .catch((err) => {
                      const msg = err instanceof Error ? err.message : "오더 실패";
                      setChatError(`오더 오류: ${msg}`);
                      if (msg === "UNAUTHORIZED") setAuthed(false);
                    })
                    .finally(() => setChatSending(false));
                }}
              >
                📋 바로 오더 실행
              </button>
            </div>
          </div>

          {/* Right Lower: Tabbed Orders / Recent Events / Preflight */}
          <div className="kairo-panel p-3 flex-1 flex flex-col min-h-[280px]">
            <div className="flex gap-1.5 mb-2.5 text-xs">
              <button
                type="button"
                onClick={() => setRightTab("orders")}
                className={`flex-1 py-1.5 rounded-lg border-2 font-extrabold ${
                  rightTab === "orders"
                    ? "bg-[#1d5f94] text-white border-[#1d5f94]"
                    : "bg-white border-[#c7dfee] text-[#28445c]"
                }`}
              >
                📌 오더 ({orders.length})
              </button>
              <button
                type="button"
                onClick={() => setRightTab("events")}
                className={`flex-1 py-1.5 rounded-lg border-2 font-extrabold ${
                  rightTab === "events"
                    ? "bg-[#1d5f94] text-white border-[#1d5f94]"
                    : "bg-white border-[#c7dfee] text-[#28445c]"
                }`}
              >
                📒 업무일지
              </button>
              <button
                type="button"
                onClick={() => setRightTab("preflight")}
                className={`flex-1 py-1.5 rounded-lg border-2 font-extrabold ${
                  rightTab === "preflight"
                    ? "bg-[#1d5f94] text-white border-[#1d5f94]"
                    : "bg-white border-[#c7dfee] text-[#28445c]"
                }`}
              >
                🔧 환경점검
              </button>
            </div>

            {rightTab === "orders" && (
              <div className="space-y-2 overflow-auto max-h-[480px] pr-0.5">
                {orders.length === 0 ? (
                  <div className="text-xs text-[#546e84] text-center py-8">
                    아직 생성된 오더가 없습니다.
                  </div>
                ) : (
                  orders.slice(0, 10).map((o) => {
                    const vis = getOrderStatusVisual(o.status);
                    const selected = o.id === selectedOrderId;
                    return (
                      <div
                        key={o.id}
                        onClick={() => {
                          setSelectedOrderId(o.id);
                          if (activeWsId) {
                            void bridgeApi.getOrderFlow(activeWsId, o.id).then((fl) => {
                              setFlowNodes(fl.nodes);
                              setOrderArtifacts(fl.artifacts);
                            });
                          }
                        }}
                        className={`p-2.5 rounded-xl border-2 text-xs cursor-pointer transition ${vis.cardClass} ${
                          selected ? "ring-2 ring-[#2563eb] shadow-sm" : ""
                        }`}
                      >
                        <div className="flex flex-wrap justify-between items-center gap-1.5 pb-1 border-b border-black/10">
                          <div className="flex items-center gap-1 min-w-0">
                            <span className="font-mono font-extrabold text-[#16324a] text-[11px]">{o.id}</span>
                            <span className="px-1.5 py-0.5 rounded bg-white/90 border border-black/15 text-[10px] font-bold text-[#1d4f7a]">
                              {o.track}
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${vis.badgeClass}`}>
                              {vis.icon} {vis.label}
                            </span>
                            {!["DONE", "REJECTED", "CANCELLED"].includes(o.status) && activeWsId && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!window.confirm(`${o.id} 오더를 취소할까요?`)) return;
                                  void bridgeApi
                                    .cancelOrder(activeWsId, o.id, o.statusRevision)
                                    .then(() => refreshWorkspace(activeWsId));
                                }}
                                className="px-1.5 py-0.5 rounded-md border border-[#dc2626] bg-[#fff1f2] text-[#991b1b] text-[10px] font-bold hover:bg-[#fee2e2]"
                              >
                                🚫
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="mt-1.5 bg-white/85 rounded-lg px-2 py-1.5 text-[#1e2d3b] whitespace-pre-wrap break-words leading-relaxed">
                          <div className="font-extrabold text-[#16324a] mb-0.5">{o.title}</div>
                          {o.instruction !== o.title && <div>{o.instruction}</div>}
                        </div>

                        <div className="flex flex-wrap gap-2 text-[10px] text-[#546e84] mt-1.5">
                          <span>🕒 {o.createdAt.slice(5, 19).replace("T", " ")}</span>
                          <span>
                            {o.mergedSha
                              ? `🔀 ${o.mergedSha.slice(0, 7)}`
                              : o.candidateSha
                                ? `후보 ${o.candidateSha.slice(0, 7)}`
                                : "커밋 없음"}
                          </span>
                          {o.errorCode && <span className="text-red-700 font-bold">⚠️ {o.errorCode}</span>}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {rightTab === "events" && (
              <ul className="text-xs space-y-1.5 overflow-auto max-h-[480px] text-[#2c465c]">
                {recentEvents.slice(0, 20).map((ev) => (
                  <li key={ev.id} className="bg-white border border-[#dcebf5] rounded-lg px-2.5 py-1.5">
                    <span className="font-mono text-[11px] text-[#64829c] mr-1.5">
                      {ev.at.slice(11, 19)}
                    </span>
                    <span className="break-words">{ev.message ?? ev.type}</span>
                  </li>
                ))}
              </ul>
            )}

            {rightTab === "preflight" && (
              <ul className="text-xs space-y-2 text-[#2c465c]">
                {preflight?.items.map((item) => (
                  <li key={item.id} className="bg-white border border-[#dcebf5] rounded-lg p-2">
                    <div className="font-bold">
                      {item.status === "OK" ? "✅" : item.status === "WARN" ? "⚠️" : "❌"} {item.label}
                      {item.version ? ` (${item.version})` : ""}
                    </div>
                    {item.message && <div className="text-[11px] text-[#546e84] mt-0.5">{item.message}</div>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </main>

      {/* Bottom Kairosoft Game Command Bar */}
      <footer className="kairo-bottombar sticky bottom-0 flex flex-wrap items-center gap-3 px-4 py-2 text-xs z-40">
        <button
          onClick={() => activeWsId && refreshWorkspace(activeWsId)}
          className="kairo-btn px-3 py-2 flex flex-col items-center leading-tight min-w-[68px]"
        >
          <span className="text-base">💾</span>
          <span>새로고침</span>
        </button>

        <div className="flex-1 bg-white/95 border-2 border-[#1f4463] rounded-xl px-3 py-1.5 shadow-[0_2px_0_#16334c] min-w-[220px]">
          <div className="flex items-center justify-between gap-2">
            <b className="text-[#16324a] truncate">
              Task: {live?.activeOrder?.title ?? "대기 중"}
            </b>
            <span className="bg-[#e3f2fc] border border-[#96c2de] rounded-md px-2 py-0.5 text-[11px] font-bold text-[#1d4f7a] shrink-0">
              Action: {live?.activeOrder?.status ?? "IDLE"}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="kairo-seg-track flex-1 h-2.5">
              <div
                className="kairo-seg-fill h-full"
                style={{ width: `${live?.activeOrder?.progressPercent ?? 0}%` }}
              />
            </div>
            <span className="font-extrabold text-[#1d4f7a] text-[11px]">
              {live?.activeOrder?.progressPercent ?? 0}%
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowStaffModal(true)}
            disabled={!activeWsId}
            className="kairo-btn px-3 py-2 flex flex-col items-center leading-tight min-w-[64px]"
          >
            <span className="text-base">👥</span>
            <span>팀</span>
          </button>
          <button
            onClick={() => setShowOrderModal(true)}
            disabled={!activeWsId}
            className="kairo-btn-primary px-3.5 py-2 flex flex-col items-center leading-tight min-w-[68px]"
          >
            <span className="text-base">📋</span>
            <span>Order</span>
          </button>
          <button
            onClick={() => setShowHistoryDrawer(true)}
            disabled={!activeWsId}
            className="kairo-btn px-3 py-2 flex flex-col items-center leading-tight min-w-[64px]"
          >
            <span className="text-base">📜</span>
            <span>이력</span>
          </button>
        </div>
      </footer>

      {/* Modal: Create / Edit Workspace */}
      {showWsModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-[100]">
          <div className="bg-[#fffaf4] border border-[#e4d3bf] rounded-2xl p-5 max-w-md w-full max-h-[90vh] overflow-auto">
            <h3 className="font-bold mb-3">
              {editingWsId ? "⚙️ 프로젝트 설정 수정" : "새 프로젝트(워크스페이스) 연결"}
            </h3>
            {wsError && <div className="mb-2 text-xs text-red-700 bg-red-50 border border-red-300 rounded-lg p-2">{wsError}</div>}
            <div className="mb-2.5">
              <div className="text-xs font-bold mb-1 text-[#1d4f7a]">프로젝트 종류 선택</div>
              <div className="grid grid-cols-1 gap-1.5">
                {(projectTypes.length > 0
                  ? projectTypes
                  : [
                      { type: "UNITY_GAME" as ProjectType, badge: "🎮 게임", label: "게임 (Unity)", description: "Unity 빌드·MP4 녹화·sprite-gen 지원" },
                      { type: "WEB_APP" as ProjectType, badge: "🖥️ 프론트엔드", label: "프론트엔드 (Web UI)", description: "화면·컴포넌트 전용 (백엔드 수정 없음)" },
                      { type: "MONOREPO_FULLSTACK" as ProjectType, badge: "🧩 풀스택", label: "풀스택 (프론트 + 백엔드)", description: "FE·BE 통합 · 백엔드→프론트 순차 협업" },
                      { type: "GENERAL_APP" as ProjectType, badge: "⚙️ 백엔드·CLI", label: "백엔드 / CLI / 일반", description: "API 서버·CLI·라이브러리 (UI 없음)" }
                    ]
                ).map((pt) => (
                  <button
                    key={pt.type}
                    type="button"
                    onClick={() => {
                      setWsProjectType(pt.type);
                      setWsRepoLayout(pt.type === "MONOREPO_FULLSTACK" ? "MONOREPO" : "SINGLE");
                    }}
                    className={`text-left px-3 py-2 rounded-xl border-2 text-xs ${
                      wsProjectType === pt.type
                        ? "bg-[#dff3e4] border-[#1f8a52] text-[#114d2d]"
                        : "bg-white border-[#d6e4ef] text-[#28445c]"
                    }`}
                  >
                    <div className="font-extrabold">
                      {pt.badge} · {pt.label}
                    </div>
                    <div className="text-[11px] opacity-80">{pt.description}</div>
                  </button>
                ))}
              </div>
            </div>
            <input
              className="w-full border border-[#e4d3bf] rounded-lg px-3 py-1.5 text-sm bg-white mb-2"
              placeholder={wsProjectType === "UNITY_GAME" ? "프로젝트 이름 (예: MyUnityGame)" : "프로젝트 이름 (예: MyWebApp)"}
              value={wsName}
              onChange={(e) => setWsName(e.target.value)}
            />
            <input
              className="w-full border border-[#e4d3bf] rounded-lg px-3 py-1.5 text-sm bg-white mb-2"
              placeholder="로컬 저장소 경로 (예: C:\Projects\MyProject)"
              value={wsRepoPath}
              onChange={(e) => setWsRepoPath(e.target.value)}
            />
            <input
              className="w-full border border-[#e4d3bf] rounded-lg px-3 py-1.5 text-sm bg-white mb-2"
              placeholder="대상 브랜치 (기본: main)"
              value={wsBranch}
              onChange={(e) => setWsBranch(e.target.value)}
            />
            <div className="grid grid-cols-2 gap-2 mb-3 text-xs">
              <label className="flex flex-col gap-1">
                <span className="font-semibold text-[#1d4f7a]">사무실 좌석 수</span>
                <select
                  className="border border-[#e4d3bf] rounded-lg px-2 py-1.5 bg-white"
                  value={wsCapacity}
                  onChange={(e) => setWsCapacity(Number(e.target.value) as 4 | 6 | 8)}
                >
                  <option value={4}>소형 (4석)</option>
                  <option value={6}>중형 (6석)</option>
                  <option value={8}>대형 (8석)</option>
                </select>
              </label>
              <label className="flex items-center gap-2 pt-5">
                <input
                  type="checkbox"
                  checked={wsRequirePlanApproval}
                  onChange={(e) => setWsRequirePlanApproval(e.target.checked)}
                />
                <span>기획 결재 게이트 사용</span>
              </label>
            </div>
            <div className="flex justify-between items-center gap-2">
              {editingWsId ? (
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg border border-red-300 text-red-700 text-xs"
                  onClick={() => {
                    if (!window.confirm("이 프로젝트를 목록에서 삭제할까요? (로컬 파일은 삭제되지 않습니다)")) return;
                    void bridgeApi
                      .deleteWorkspace(editingWsId)
                      .then(() => {
                        setWorkspaces((prev) => {
                          const next = prev.filter((w) => w.id !== editingWsId);
                          if (activeWsId === editingWsId) setActiveWsId(next[0]?.id ?? "");
                          return next;
                        });
                        setShowWsModal(false);
                        setEditingWsId(null);
                      })
                      .catch((err) => setWsError(err instanceof Error ? err.message : "삭제 실패"));
                  }}
                >
                  삭제
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button className="px-3 py-1.5 rounded-lg border" onClick={() => setShowWsModal(false)}>
                  취소
                </button>
                <button
                  className="px-3 py-1.5 rounded-lg bg-[#2f7fd6] text-white font-semibold"
                  onClick={() => {
                    if (!wsName.trim() || !wsRepoPath.trim()) {
                      setWsError("프로젝트 이름과 로컬 저장소 경로를 모두 입력해 주세요.");
                      return;
                    }
                    setWsError("");
                    const payload = {
                      name: wsName.trim(),
                      repoPath: wsRepoPath.trim(),
                      targetBranch: wsBranch.trim() || "main",
                      projectType: wsProjectType,
                      repoLayout: wsRepoLayout,
                      roomCapacity: wsCapacity,
                      requirePlanApproval: wsRequirePlanApproval
                    };
                    const req = editingWsId
                      ? bridgeApi.updateWorkspace(editingWsId, payload)
                      : bridgeApi.createWorkspace(payload);

                    void req
                      .then((res) => {
                        setWorkspaces((prev) =>
                          editingWsId
                            ? prev.map((w) => (w.id === editingWsId ? res.workspace : w))
                            : [res.workspace, ...prev]
                        );
                        setActiveWsId(res.workspace.id);
                        setShowWsModal(false);
                        setEditingWsId(null);
                        return refreshWorkspace(res.workspace.id);
                      })
                      .catch((err) => {
                        const msg = err instanceof Error ? err.message : "저장 실패";
                        setWsError(`저장 오류: ${msg}`);
                        if (msg === "UNAUTHORIZED") setAuthed(false);
                      });
                  }}
                >
                  {editingWsId ? "저장" : "생성"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Staff Manage (Register + Active/Bench Swap + Edit/Delete) */}
      {showStaffModal && activeWsId && (
        <StaffManageModal
          staff={staff}
          roles={roles}
          onClose={() => setShowStaffModal(false)}
          onCreate={async (body) => {
            await bridgeApi.createStaff(activeWsId, body);
            await refreshWorkspace(activeWsId);
          }}
          onSwapState={async (staffId, nextState) => {
            await bridgeApi.updateStaff(activeWsId, staffId, { state: nextState });
            await refreshWorkspace(activeWsId);
          }}
          onChangeEngine={async (staffId, engine) => {
            await bridgeApi.updateStaff(activeWsId, staffId, { engine });
            await refreshWorkspace(activeWsId);
          }}
          onDelete={async (staffId) => {
            await bridgeApi.deleteStaff(activeWsId, staffId);
            await refreshWorkspace(activeWsId);
          }}
        />
      )}

      {/* Modal: Create Order with Pipeline Chips */}
      {showOrderModal && activeWsId && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-[100]">
          <div className="bg-[#fffaf4] border border-[#e4d3bf] rounded-2xl p-5 max-w-lg w-full">
            <h3 className="font-bold mb-3">새 오더 지시</h3>
            {orderError && (
              <div className="mb-2 text-xs text-red-700 bg-red-50 border border-red-300 rounded-lg p-2">
                ❌ {orderError}
              </div>
            )}
            <div className="flex gap-2 mb-2">
              {(["DEV", "FULL", "ASSET_DESIGN", "DIRECT"] as OrderTrackType[]).map((t) => (
                <button
                  key={t}
                  onClick={() => {
                    setOrderTrack(t);
                    setChipOverrides({});
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs border ${
                    orderTrack === t ? "bg-[#2f7fd6] text-white border-[#2f7fd6]" : "bg-white"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="mb-2">
              <div className="text-xs font-semibold mb-1">실행 모드</div>
              <div className="flex gap-2 text-xs">
                {execModes.map((m) => (
                  <button
                    key={m.mode}
                    disabled={!m.available}
                    className={`px-2.5 py-1 rounded-lg border ${
                      m.available ? "bg-[#dff3e4] border-[#9ccfae]" : "bg-[#f3ece2] text-[#8a7560]"
                    }`}
                  >
                    {m.label} {m.statusBadge ? `(${m.statusBadge})` : ""}
                  </button>
                ))}
              </div>
            </div>

            {activeWs?.repoLayout === "MONOREPO" && activeWs.monorepoPackages && activeWs.monorepoPackages.length > 0 && (
              <div className="mb-3">
                <div className="text-xs font-semibold mb-1">
                  🧩 대상 모노레포 패키지 (미선택 시 전체 Full-Stack)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activeWs.monorepoPackages.map((pkg) => {
                    const checked = selectedPackages.includes(pkg.path);
                    return (
                      <button
                        key={pkg.path}
                        type="button"
                        onClick={() =>
                          setSelectedPackages((prev) =>
                            checked ? prev.filter((p) => p !== pkg.path) : [...prev, pkg.path]
                          )
                        }
                        className={`px-2 py-1 rounded-full text-xs border ${
                          checked
                            ? "bg-[#e0f2fe] border-[#0284c7] text-[#075985] font-bold"
                            : "bg-white border-[#c7dfee] text-[#334e68]"
                        }`}
                      >
                        {pkg.path} ({pkg.role})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {previewPlan && (
              <div className="mb-3">
                <div className="text-xs font-semibold mb-1">파이프라인 단계 (칩 클릭으로 ON/OFF)</div>
                <div className="flex flex-wrap gap-1.5">
                  {previewPlan.nodes.map((n) => (
                    <button
                      key={n.nodeId}
                      disabled={!n.optional}
                      onClick={() =>
                        setChipOverrides((prev) => ({ ...prev, [n.nodeId]: !n.included }))
                      }
                      className={`px-2 py-1 rounded-full text-xs border ${
                        n.included
                          ? "bg-[#e7f3ff] border-[#2f7fd6] text-[#1d4f8c]"
                          : "bg-gray-100 border-dashed text-gray-400"
                      }`}
                    >
                      {n.roleTitle} {n.included ? "ON" : "OFF"}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <input
              className="w-full border border-[#e4d3bf] rounded-lg px-3 py-1.5 text-sm bg-white mb-2"
              placeholder="오더 제목"
              value={orderTitle}
              onChange={(e) => setOrderTitle(e.target.value)}
            />
            <textarea
              className="w-full border border-[#e4d3bf] rounded-lg px-3 py-1.5 text-sm bg-white mb-3 h-24"
              placeholder="구체적인 지시 내용"
              value={orderInstruction}
              onChange={(e) => setOrderInstruction(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button className="px-3 py-1.5 rounded-lg border" onClick={() => setShowOrderModal(false)}>
                취소
              </button>
              <button
                type="button"
                disabled={orderSubmitting}
                className="px-3 py-1.5 rounded-lg bg-[#2f7fd6] text-white font-semibold disabled:opacity-50"
                onClick={() => {
                  const titleVal = orderTitle.trim() || orderInstruction.trim().slice(0, 40);
                  const instrVal = orderInstruction.trim() || orderTitle.trim();
                  if (!titleVal || !instrVal) {
                    setOrderError("오더 제목 또는 지시 내용을 입력해 주세요.");
                    return;
                  }
                  setOrderError("");
                  setOrderSubmitting(true);
                  void bridgeApi
                    .createOrder(activeWsId, {
                      title: titleVal,
                      instruction: instrVal,
                      track: orderTrack,
                      nodeOverrides: chipOverrides,
                      targetPackages: selectedPackages.length > 0 ? selectedPackages : undefined
                    })
                    .then(() => {
                      setShowOrderModal(false);
                      setOrderTitle("");
                      setOrderInstruction("");
                      setSelectedPackages([]);
                      return refreshWorkspace(activeWsId);
                    })
                    .catch((err) => {
                      const msg = err instanceof Error ? err.message : "오더 생성 실패";
                      setOrderError(`오더 실행 실패: ${msg}`);
                      if (msg === "UNAUTHORIZED") setAuthed(false);
                    })
                    .finally(() => setOrderSubmitting(false));
                }}
              >
                {orderSubmitting ? "실행 중..." : "오더 실행"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Request Revision */}
      {showRevisionModal && live?.pmApprovalGate && activeWsId && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-[100]">
          <div className="bg-[#fffaf4] border border-[#e4d3bf] rounded-2xl p-5 max-w-md w-full">
            <h3 className="font-bold mb-2">✏️ 부분 수정 요청 (Request Revision)</h3>
            <select
              className="w-full border border-[#e4d3bf] rounded-lg px-3 py-1.5 text-sm bg-white mb-2"
              value={revTargetNodeId}
              onChange={(e) => setRevTargetNodeId(e.target.value)}
            >
              {live.pmApprovalGate.revisionTargetNodes.map((n) => (
                <option key={n.nodeId} value={n.nodeId}>
                  {n.label}
                </option>
              ))}
            </select>
            <textarea
              className="w-full border border-[#e4d3bf] rounded-lg px-3 py-1.5 text-sm bg-white mb-3 h-24"
              placeholder="수정 피드백을 입력하세요"
              value={revFeedback}
              onChange={(e) => setRevFeedback(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button className="px-3 py-1.5 rounded-lg border" onClick={() => setShowRevisionModal(false)}>
                취소
              </button>
              <button
                className="px-3 py-1.5 rounded-lg bg-[#8b5cf6] text-white"
                onClick={() => {
                  void bridgeApi
                    .requestRevision(activeWsId, live.pmApprovalGate!.orderId, {
                      expectedRevision: live.pmApprovalGate!.expectedRevision,
                      targetNodeId: revTargetNodeId,
                      feedback: revFeedback
                    })
                    .then(() => {
                      setShowRevisionModal(false);
                      setRevFeedback("");
                      return refreshWorkspace(activeWsId);
                    });
                }}
              >
                재실행 요청
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Drawer: Order History */}
      {showHistoryDrawer && activeWsId && (
        <OrderHistoryDrawer
          orders={orders}
          onClose={() => setShowHistoryDrawer(false)}
          onSelectOrder={(oid) => {
            setSelectedOrderId(oid);
            void bridgeApi.getOrderFlow(activeWsId, oid).then((fl) => {
              setFlowNodes(fl.nodes);
              setOrderArtifacts(fl.artifacts);
            });
          }}
          onCloneOrder={(oid) =>
            void bridgeApi.cloneOrder(activeWsId, oid).then(() => refreshWorkspace(activeWsId))
          }
          onRetryOrder={(o) =>
            void bridgeApi
              .retryOrder(activeWsId, o.id, o.statusRevision)
              .then(() => refreshWorkspace(activeWsId))
          }
          onCancelOrder={(o) => {
            if (!window.confirm(`${o.id} 오더를 취소할까요?`)) return;
            void bridgeApi
              .cancelOrder(activeWsId, o.id, o.statusRevision)
              .then(() => refreshWorkspace(activeWsId));
          }}
        />
      )}

      {/* Modal: Review Artifact */}
      {showReviewModal && activeWsId && (() => {
        const selectedOrder = orders.find((o) => o.id === selectedOrderId);
        if (!selectedOrder) return null;
        return (
          <ReviewArtifactModal
            order={selectedOrder}
            projectType={activeWs?.projectType}
            artifacts={orderArtifacts}
            onClose={() => setShowReviewModal(false)}
            onApproveMerge={() =>
              void bridgeApi
                .approveMerge(activeWsId, selectedOrder.id, selectedOrder.statusRevision)
                .then(() => {
                  setShowReviewModal(false);
                  return refreshWorkspace(activeWsId);
                })
            }
            onOpenRevision={() => {
              setShowReviewModal(false);
              setRevTargetNodeId(live?.pmApprovalGate?.revisionTargetNodes[0]?.nodeId ?? "");
              setShowRevisionModal(true);
            }}
            onReject={() =>
              void bridgeApi
                .rejectOrder(activeWsId, selectedOrder.id, selectedOrder.statusRevision)
                .then(() => {
                  setShowReviewModal(false);
                  return refreshWorkspace(activeWsId);
                })
            }
          />
        );
      })()}

      {/* Modal: Office Decorate */}
      {showDecorateModal && activeWsId && layout && (
        <OfficeDecorateModal
          layout={layout}
          onClose={() => setShowDecorateModal(false)}
          onSave={(nextLayout) =>
            void bridgeApi.saveOfficeLayout(activeWsId, nextLayout).then((res) => {
              setLayout(res.layout);
              setShowDecorateModal(false);
            })
          }
        />
      )}
    </div>
  );
}
