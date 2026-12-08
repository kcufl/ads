import { useState } from "react";
import type {
  AgentEngineType,
  RoleCatalogDefinition,
  RoleId,
  StaffRecord
} from "@ads/shared-types";

interface Props {
  staff: StaffRecord[];
  roles: RoleCatalogDefinition[];
  onClose: () => void;
  onCreate: (body: { name: string; roleId: RoleId; engine: AgentEngineType; state: "ACTIVE" | "BENCH" }) => Promise<void>;
  onSwapState: (staffId: string, nextState: "ACTIVE" | "BENCH") => Promise<void>;
  onChangeEngine: (staffId: string, engine: AgentEngineType) => Promise<void>;
  onDelete: (staffId: string) => Promise<void>;
}

const ENGINES: AgentEngineType[] = ["codex-cli", "antigravity", "grok-build", "claude-code", "custom-cli"];

export function StaffManageModal({
  staff,
  roles,
  onClose,
  onCreate,
  onSwapState,
  onChangeEngine,
  onDelete
}: Props) {
  const [roleId, setRoleId] = useState<RoleId>("PLANNER");
  const [name, setName] = useState("");
  const [engine, setEngine] = useState<AgentEngineType>("codex-cli");
  const [state, setState] = useState<"ACTIVE" | "BENCH">("ACTIVE");
  const [error, setError] = useState("");

  const roleDef = roles.find((r) => r.roleId === roleId);
  const activeList = staff.filter((s) => s.state === "ACTIVE");
  const benchList = staff.filter((s) => s.state === "BENCH");

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-[100]" role="dialog" aria-label="직원 관리">
      <div className="bg-[#fffaf4] border border-[#e4d3bf] rounded-2xl p-5 max-w-2xl w-full max-h-[90vh] overflow-auto">
        <div className="flex justify-between items-center mb-3">
          <h3 className="font-bold text-base">👥 직원 등록 및 팀 편성 (ACTIVE / BENCH 스왑)</h3>
          <button className="px-2.5 py-1 rounded-lg border text-xs bg-white" onClick={onClose}>
            닫기
          </button>
        </div>

        {error && <div className="mb-2 text-xs text-red-700 bg-red-50 border border-red-300 rounded-lg p-2">{error}</div>}

        {/* 신규 등록 폼 */}
        <div className="bg-white border border-[#e4d3bf] rounded-xl p-3 mb-4">
          <div className="text-xs font-bold mb-2">+ 신규 직원 등록</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
            <select
              aria-label="직군 선택"
              className="border border-[#e4d3bf] rounded-lg px-2.5 py-1.5 text-xs bg-white"
              value={roleId}
              onChange={(e) => {
                const next = e.target.value as RoleId;
                setRoleId(next);
                const def = roles.find((r) => r.roleId === next);
                if (def) setEngine(def.recommendedEngine);
              }}
            >
              {roles.map((r) => (
                <option key={r.roleId} value={r.roleId}>
                  {r.defaultTitle} ({r.roleId})
                </option>
              ))}
              <option value="CUSTOM">커스텀 직군 (CUSTOM)</option>
            </select>

            <input
              aria-label="직원 이름"
              className="border border-[#e4d3bf] rounded-lg px-2.5 py-1.5 text-xs bg-white"
              placeholder="직원 이름 (예: 기획-Codex)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />

            <select
              aria-label="엔진 선택"
              className="border border-[#e4d3bf] rounded-lg px-2.5 py-1.5 text-xs bg-white"
              value={engine}
              onChange={(e) => setEngine(e.target.value as AgentEngineType)}
            >
              {ENGINES.map((e) => (
                <option key={e} value={e}>
                  {e} {roleDef?.recommendedEngine === e ? "⭐ 추천" : ""}
                </option>
              ))}
            </select>

            <select
              aria-label="배치 상태"
              className="border border-[#e4d3bf] rounded-lg px-2.5 py-1.5 text-xs bg-white"
              value={state}
              onChange={(e) => setState(e.target.value as "ACTIVE" | "BENCH")}
            >
              <option value="ACTIVE">ACTIVE (책상 배치 · 기존 동일 직군은 BENCH 이동)</option>
              <option value="BENCH">BENCH (예비 인력)</option>
            </select>
          </div>

          {roleDef && (
            <div className="text-[11px] bg-[#eef6ff] border border-[#bdd8f6] rounded-lg p-2 mb-2">
              ⭐ 추천: <b>{roleDef.recommendedEngine}</b> — {roleDef.recommendationReason}
            </div>
          )}

          <button
            className="px-3 py-1.5 rounded-lg bg-[#2f7fd6] text-white text-xs font-semibold"
            onClick={() => {
              setError("");
              void onCreate({
                name: name.trim() || `${roleDef?.defaultTitle ?? "직원"}-${engine}`,
                roleId,
                engine,
                state
              })
                .then(() => {
                  setName("");
                  onClose();
                })
                .catch((e) => setError(e instanceof Error ? e.message : "등록 실패"));
            }}
          >
            직원 추가
          </button>
        </div>

        {/* 현재 팀 목록 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div>
            <div className="font-bold mb-1.5">활성 직원 (ACTIVE · {activeList.length})</div>
            <div className="space-y-2">
              {activeList.map((s) => (
                <div key={s.id} className="bg-white border border-[#9ccfae] rounded-xl p-2.5">
                  <div className="font-bold">
                    {s.name} <span className="text-[#8a7560]">({s.roleId})</span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-1.5">
                    <select
                      aria-label={`${s.name} 엔진`}
                      className="border rounded px-1.5 py-0.5 text-[11px] bg-white"
                      value={s.engine}
                      onChange={(e) => void onChangeEngine(s.id, e.target.value as AgentEngineType)}
                    >
                      {ENGINES.map((en) => (
                        <option key={en} value={en}>
                          {en}
                        </option>
                      ))}
                    </select>
                    <button
                      className="px-2 py-0.5 rounded border bg-[#f6eee4]"
                      onClick={() => void onSwapState(s.id, "BENCH")}
                    >
                      BENCH로 이동
                    </button>
                    <button
                      className="px-2 py-0.5 rounded border border-red-300 text-red-700"
                      onClick={() =>
                        void onDelete(s.id).catch((e) =>
                          setError(e instanceof Error ? e.message : "삭제 불가 (진행 중 오더 배정)")
                        )
                      }
                    >
                      삭제
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="font-bold mb-1.5">예비 인력 (BENCH · {benchList.length})</div>
            <div className="space-y-2">
              {benchList.length === 0 ? (
                <div className="text-[#8a7560]">대기 중인 예비 인력이 없습니다.</div>
              ) : (
                benchList.map((s) => (
                  <div key={s.id} className="bg-white border border-[#e4d3bf] rounded-xl p-2.5">
                    <div className="font-bold">
                      {s.name} <span className="text-[#8a7560]">({s.roleId})</span>
                    </div>
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <button
                        className="px-2 py-0.5 rounded bg-[#2e9d62] text-white"
                        onClick={() => void onSwapState(s.id, "ACTIVE")}
                      >
                        🔄 ACTIVE로 교체(Swap)
                      </button>
                      <button
                        className="px-2 py-0.5 rounded border border-red-300 text-red-700"
                        onClick={() =>
                          void onDelete(s.id).catch((e) =>
                            setError(e instanceof Error ? e.message : "삭제 실패")
                          )
                        }
                      >
                        삭제
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
