import type { DebugEnvironment } from '../contracts/environment.js';
export class DebugEnvironmentService {
  constructor(private readonly startup: Omit<DebugEnvironment, 'checkedAt'>) {}
  read(): DebugEnvironment {
    return { ...this.startup, checkedAt: new Date().toISOString() };
  }
}
