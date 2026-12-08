import { useState } from "react";
import type { OfficeLayoutV1 } from "@ads/shared-types";

interface Props {
  layout: OfficeLayoutV1;
  onClose: () => void;
  onSave: (layout: OfficeLayoutV1) => void;
}

const THEMES = [
  { id: "wood-classic", label: "우드 오피스 (기본)" },
  { id: "cyberpunk-lab", label: "사이버펑크 연구실" },
  { id: "modern-startup", label: "모던 IT 스타트업" },
  { id: "cozy-attic", label: "아늑한 다락방" }
];

export function OfficeDecorateModal({ layout, onClose, onSave }: Props) {
  const [themeId, setThemeId] = useState(layout.theme.themeId);
  const [propsList, setPropsList] = useState(layout.props);

  const addProp = (kind: string) => {
    setPropsList((prev) => [
      ...prev,
      {
        propId: `prop-${Date.now().toString(36)}`,
        kind,
        x: 320 + (prev.length % 5) * 220,
        y: 620,
        rotation: 0,
        z: prev.length + 1
      }
    ]);
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50" role="dialog" aria-label="사무실 꾸미기">
      <div className="bg-[#fffaf4] border border-[#e4d3bf] rounded-2xl p-5 max-w-md w-full">
        <h3 className="font-bold mb-3">🪑 사무실 꾸미기</h3>
        <div className="mb-3">
          <div className="text-xs font-semibold mb-1">인테리어 테마</div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {THEMES.map((t) => (
              <button
                key={t.id}
                onClick={() => setThemeId(t.id)}
                className={`px-2.5 py-2 rounded-xl border text-left ${
                  themeId === t.id ? "bg-[#dff3e4] border-[#2e9d62] font-bold" : "bg-white"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mb-3">
          <div className="text-xs font-semibold mb-1">소품 추가</div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {["server_rack", "whiteboard", "coffee_machine", "arcade", "plant"].map((k) => (
              <button key={k} className="px-2 py-1 rounded-lg border bg-white" onClick={() => addProp(k)}>
                + {k}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-[#8a7560] mt-2">
            배치된 소품: {propsList.map((p) => p.kind).join(", ") || "없음"}
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <button className="px-3 py-1.5 rounded-lg border text-xs" onClick={onClose}>
            취소
          </button>
          <button
            className="px-3 py-1.5 rounded-lg bg-[#2f7fd6] text-white text-xs font-semibold"
            onClick={() =>
              onSave({
                ...layout,
                theme: { ...layout.theme, themeId },
                props: propsList
              })
            }
          >
            저장
          </button>
        </div>
      </div>
    </div>
  );
}
