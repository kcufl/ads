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
  OrderResultSummary,
  OrderTrackType,
  PreflightReport,
  ProjectType,
  ProjectTypeProfile,
  RepoLayout,
  RoleCatalogDefinition,
  StaffRecord,
  WorkspaceRecord
} from "@ads/shared-types";

let csrfToken = "";

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (init.method && init.method !== "GET" && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const res = await fetch(url, { ...init, headers, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `HTTP_${res.status}`);
  }
  return data as T;
}

export const bridgeApi = {
  async exchangeBootstrapToken(token: string) {
    const res = await apiFetch<{ ok: boolean; csrfToken: string }>("/api/session", {
      method: "POST",
      body: JSON.stringify({ token })
    });
    setCsrfToken(res.csrfToken);
    return res;
  },
  async checkSession() {
    const res = await apiFetch<{ authenticated: boolean; csrfToken: string }>("/api/session");
    setCsrfToken(res.csrfToken);
    return res;
  },
  getPreflight: (projectType?: ProjectType) =>
    apiFetch<PreflightReport>(
      `/api/system/preflight${projectType ? `?projectType=${encodeURIComponent(projectType)}` : ""}`
    ),
  getRoles: () =>
    apiFetch<{
      roles: RoleCatalogDefinition[];
      executionModes: ExecutionModeOptionMeta[];
      projectTypes: ProjectTypeProfile[];
    }>("/api/roles"),
  listWorkspaces: () => apiFetch<{ workspaces: WorkspaceRecord[] }>("/api/workspaces"),
  createWorkspace: (body: {
    name: string;
    repoPath: string;
    targetBranch?: string;
    projectType?: ProjectType;
    repoLayout?: RepoLayout;
    roomCapacity?: 4 | 6 | 8;
  }) =>
    apiFetch<{ workspace: WorkspaceRecord }>("/api/workspaces", { method: "POST", body: JSON.stringify(body) }),
  updateWorkspace: (
    wsId: string,
    body: {
      name?: string;
      repoPath?: string;
      targetBranch?: string;
      projectType?: ProjectType;
      repoLayout?: RepoLayout;
      roomCapacity?: 4 | 6 | 8;
      requirePlanApproval?: boolean;
    }
  ) =>
    apiFetch<{ workspace: WorkspaceRecord }>(`/api/workspaces/${wsId}`, {
      method: "PATCH",
      body: JSON.stringify(body)
    }),
  deleteWorkspace: (wsId: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspaces/${wsId}`, { method: "DELETE" }),
  getOffice: (wsId: string) =>
    apiFetch<{ workspace: WorkspaceRecord; layout: OfficeLayoutV1; staff: StaffRecord[] }>(
      `/api/workspaces/${wsId}/office`
    ),
  getLive: (wsId: string) => apiFetch<OfficeLiveOverlayState>(`/api/workspaces/${wsId}/office/live`),
  createStaff: (wsId: string, body: Record<string, unknown>) =>
    apiFetch<{ staff: StaffRecord }>(`/api/workspaces/${wsId}/staff`, {
      method: "POST",
      body: JSON.stringify(body)
    }),
  updateStaff: (wsId: string, staffId: string, body: Record<string, unknown>) =>
    apiFetch<{ staff: StaffRecord }>(`/api/workspaces/${wsId}/staff/${staffId}`, {
      method: "PATCH",
      body: JSON.stringify(body)
    }),
  previewPlan: (wsId: string, body: { track: OrderTrackType; nodeOverrides?: Record<string, boolean> }) =>
    apiFetch<{ plan: ExecutionPlan; executionModes: ExecutionModeOptionMeta[] }>(
      `/api/workspaces/${wsId}/orders/preview-plan`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  listOrders: (wsId: string) =>
    apiFetch<{ orders: OrderRecord[]; recentEvents: OrderEventRecord[] }>(`/api/workspaces/${wsId}/orders`),
  createOrder: (wsId: string, body: Record<string, unknown>) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders`, {
      method: "POST",
      body: JSON.stringify(body)
    }),
  getOrderFlow: (wsId: string, orderId: string) =>
    apiFetch<{ order: OrderRecord; nodes: OrderFlowNode[]; artifacts: ArtifactRecord[]; events: OrderEventRecord[] }>(
      `/api/workspaces/${wsId}/orders/${orderId}/flow`
    ),
  getOrderSummary: (wsId: string, orderId: string) =>
    apiFetch<{ summary: OrderResultSummary | null }>(`/api/workspaces/${wsId}/orders/${orderId}/summary`),
  getOrderLogs: (wsId: string, orderId: string) =>
    apiFetch<{ events: OrderEventRecord[]; files: { name: string; content: string }[] }>(
      `/api/workspaces/${wsId}/orders/${orderId}/logs`
    ),
  cloneOrder: (wsId: string, orderId: string) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/clone`, {
      method: "POST",
      body: JSON.stringify({ commandId: crypto.randomUUID() })
    }),
  saveOfficeLayout: (wsId: string, layout: OfficeLayoutV1) =>
    apiFetch<{ layout: OfficeLayoutV1 }>(`/api/workspaces/${wsId}/office/layout`, {
      method: "PUT",
      body: JSON.stringify(layout)
    }),
  deleteStaff: (wsId: string, staffId: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspaces/${wsId}/staff/${staffId}`, { method: "DELETE" }),
  approvePlan: (wsId: string, orderId: string, expectedRevision: number) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/approve-plan`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision, commandId: crypto.randomUUID() })
    }),
  approveMerge: (wsId: string, orderId: string, expectedRevision: number) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/approve-merge`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision, commandId: crypto.randomUUID() })
    }),
  requestRevision: (
    wsId: string,
    orderId: string,
    body: { expectedRevision: number; targetNodeId: string; feedback: string }
  ) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/revise`, {
      method: "POST",
      body: JSON.stringify({ ...body, commandId: crypto.randomUUID() })
    }),
  rejectOrder: (wsId: string, orderId: string, expectedRevision: number, feedback?: string) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/reject`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision, feedback, commandId: crypto.randomUUID() })
    }),
  resumeOrder: (wsId: string, orderId: string, expectedRevision: number) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/resume`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision, commandId: crypto.randomUUID() })
    }),
  retryOrder: (wsId: string, orderId: string, expectedRevision: number) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/retry`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision, commandId: crypto.randomUUID() })
    }),
  cancelOrder: (wsId: string, orderId: string, expectedRevision: number) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/orders/${orderId}/cancel`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision, commandId: crypto.randomUUID() })
    }),
  listChat: (wsId: string, staffId?: string) =>
    apiFetch<{ messages: ChatMessageRecord[] }>(
      `/api/workspaces/${wsId}/chat${staffId ? `?staffId=${encodeURIComponent(staffId)}` : ""}`
    ),
  sendChat: (wsId: string, staffId: string | undefined, body: string) =>
    apiFetch<{ pmMessageId: number; agentMessageId: number; reply: string }>(
      `/api/workspaces/${wsId}/chat`,
      { method: "POST", body: JSON.stringify({ staffId, body }) }
    ),
  chatToOrder: (wsId: string, messageId: number) =>
    apiFetch<{ order: OrderRecord }>(`/api/workspaces/${wsId}/chat/${messageId}/to-order`, {
      method: "POST",
      body: JSON.stringify({ track: "DEV" })
    })
};
