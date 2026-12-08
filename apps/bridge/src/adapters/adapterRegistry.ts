import type { AgentEngineType } from "@ads/shared-types";
import type { BridgeConfig } from "../config.js";
import { CodexAdapter } from "./codexAdapter.js";
import { FakeAdapter } from "./fakeAdapter.js";
import { AntiAdapter, ClaudeAdapter, CustomCliAdapter, GrokAdapter } from "./otherAdapters.js";
import type { AgentAdapter, AgentHealth } from "./types.js";

export class AdapterRegistry {
  private readonly adapters = new Map<AgentEngineType, AgentAdapter>();

  constructor(config?: BridgeConfig, useFake = false) {
    if (useFake) {
      for (const engine of [
        "codex-cli",
        "antigravity",
        "grok-build",
        "claude-code",
        "custom-cli"
      ] as AgentEngineType[]) {
        this.adapters.set(engine, new FakeAdapter(engine));
      }
      return;
    }

    this.adapters.set("codex-cli", new CodexAdapter());
    this.adapters.set("claude-code", new ClaudeAdapter());
    this.adapters.set("antigravity", new AntiAdapter());
    this.adapters.set("grok-build", new GrokAdapter());
    this.adapters.set("custom-cli", new CustomCliAdapter(config?.customCli ?? null));
  }

  public register(adapter: AgentAdapter): void {
    this.adapters.set(adapter.engine, adapter);
  }

  public get(engine: AgentEngineType): AgentAdapter {
    const found = this.adapters.get(engine);
    if (!found) throw new Error(`Unknown engine: ${engine}`);
    return found;
  }

  public async healthCheckAll(): Promise<Record<AgentEngineType, AgentHealth>> {
    const entries = await Promise.all(
      Array.from(this.adapters.entries()).map(async ([engine, adapter]) => [
        engine,
        await adapter.healthCheck()
      ])
    );
    return Object.fromEntries(entries) as Record<AgentEngineType, AgentHealth>;
  }
}
