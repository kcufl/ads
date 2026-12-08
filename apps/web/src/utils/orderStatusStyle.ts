import type { OrderStatus } from "@ads/shared-types";

export interface OrderStatusVisual {
  label: string;
  icon: string;
  badgeClass: string;
  cardClass: string;
}

const MAP: Record<OrderStatus, OrderStatusVisual> = {
  QUEUED: {
    label: "대기중",
    icon: "⏳",
    badgeClass: "bg-slate-600 text-white",
    cardClass: "border-slate-300 border-l-4 border-l-slate-500 bg-slate-50/60"
  },
  PLANNING: {
    label: "기획중",
    icon: "🔄",
    badgeClass: "bg-blue-600 text-white",
    cardClass: "border-blue-300 border-l-4 border-l-blue-600 bg-blue-50/40"
  },
  PRODUCING: {
    label: "작업중",
    icon: "🔄",
    badgeClass: "bg-blue-600 text-white",
    cardClass: "border-blue-300 border-l-4 border-l-blue-600 bg-blue-50/40"
  },
  INTEGRATING: {
    label: "통합중",
    icon: "🔄",
    badgeClass: "bg-sky-600 text-white",
    cardClass: "border-sky-300 border-l-4 border-l-sky-600 bg-sky-50/40"
  },
  VERIFYING: {
    label: "검증중",
    icon: "🎬",
    badgeClass: "bg-cyan-700 text-white",
    cardClass: "border-cyan-300 border-l-4 border-l-cyan-600 bg-cyan-50/40"
  },
  MERGING: {
    label: "병합중",
    icon: "🔀",
    badgeClass: "bg-teal-700 text-white",
    cardClass: "border-teal-300 border-l-4 border-l-teal-600 bg-teal-50/40"
  },
  PLAN_REVIEW: {
    label: "기획 결재대기",
    icon: "📋",
    badgeClass: "bg-amber-600 text-white",
    cardClass: "border-amber-400 border-l-4 border-l-amber-500 bg-amber-50/60"
  },
  REVIEW_READY: {
    label: "최종 결재대기",
    icon: "🎬",
    badgeClass: "bg-amber-600 text-white",
    cardClass: "border-amber-400 border-l-4 border-l-amber-500 bg-amber-50/60"
  },
  REVISING: {
    label: "수정 재작업",
    icon: "✏️",
    badgeClass: "bg-purple-600 text-white",
    cardClass: "border-purple-300 border-l-4 border-l-purple-600 bg-purple-50/50"
  },
  ON_HOLD: {
    label: "보류",
    icon: "⏸",
    badgeClass: "bg-indigo-600 text-white",
    cardClass: "border-indigo-300 border-l-4 border-l-indigo-600 bg-indigo-50/50"
  },
  DONE: {
    label: "완료",
    icon: "✅",
    badgeClass: "bg-emerald-600 text-white",
    cardClass: "border-emerald-300 border-l-4 border-l-emerald-600 bg-emerald-50/40"
  },
  FAILED: {
    label: "실패",
    icon: "❌",
    badgeClass: "bg-red-600 text-white",
    cardClass: "border-red-300 border-l-4 border-l-red-600 bg-red-50/55"
  },
  REJECTED: {
    label: "반려",
    icon: "🚫",
    badgeClass: "bg-rose-600 text-white",
    cardClass: "border-rose-300 border-l-4 border-l-rose-600 bg-rose-50/45"
  },
  CANCELLING: {
    label: "취소중",
    icon: "⛔",
    badgeClass: "bg-gray-600 text-white",
    cardClass: "border-gray-300 border-l-4 border-l-gray-500 bg-gray-100/70"
  },
  CANCELLED: {
    label: "취소됨",
    icon: "⛔",
    badgeClass: "bg-gray-500 text-white",
    cardClass: "border-gray-300 border-l-4 border-l-gray-400 bg-gray-100/70"
  }
};

export function getOrderStatusVisual(status: string | undefined): OrderStatusVisual {
  if (status && status in MAP) {
    return MAP[status as OrderStatus];
  }
  return {
    label: status ?? "알수없음",
    icon: "•",
    badgeClass: "bg-slate-500 text-white",
    cardClass: "border-slate-300 border-l-4 border-l-slate-400 bg-white"
  };
}
