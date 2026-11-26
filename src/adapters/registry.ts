import { AntigravityAdapter } from './antigravity-adapter.js';
import { ClaudeCodeAdapter } from './claude-adapter.js';
import { MockAgentAdapter } from './mock-adapter.js';
import { OpenCodeAdapter } from './opencode-adapter.js';
import type { AgentAdapter, RuntimeCapabilities } from './types.js';

export class AdapterRegistry {
  private readonly adapters = new Map<string, AgentAdapter>();

  constructor(includeDefaults: boolean = true) {
    if (includeDefaults) {
      this.register(new OpenCodeAdapter());
      this.register(new ClaudeCodeAdapter());
      this.register(new AntigravityAdapter());
      this.register(new MockAgentAdapter());
    }
  }

  register(adapter: AgentAdapter): void {
    this.adapters.set(adapter.name, adapter);
  }

  get(name: string): AgentAdapter {
    const adapter = this.adapters.get(name);
    if (!adapter) {
      throw new Error(
        `Unknown agent adapter "${name}". Available: ${[...this.adapters.keys()].join(', ')}`
      );
    }
    return adapter;
  }

  listNames(): string[] {
    return [...this.adapters.keys()];
  }

  async detectAll(): Promise<RuntimeCapabilities[]> {
    return Promise.all([...this.adapters.values()].map((a) => a.detectRuntime()));
  }
}
