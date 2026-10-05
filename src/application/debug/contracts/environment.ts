export interface DebugEnvironment {
  protocolVersion: '0.4';
  debugProtocolVersion: '1.0';
  serverInstanceId: string;
  checkedAt: string;
  serviceMode: 'read' | 'script' | 'real';
  engine: 'manual' | 'langchain' | null;
  model: string | null;
  debugEnabled: true;
  capabilities: {
    environment: true;
    execution: boolean;
    learningContext: true;
    resetLearning: true;
  };
}
