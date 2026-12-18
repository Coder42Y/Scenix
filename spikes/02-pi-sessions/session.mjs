import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import Type from 'typebox';

export async function openSession({ cwd, agentDir, modelRuntime, model }) {
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    disabledBuiltinExtensions: ['mcp'],
    noSkills: true,
    noPromptTemplates: true,
    noContextFiles: true,
    systemPrompt: 'Read the marker for the current project with project_marker.',
    extensionFactories: [pi => {
      pi.registerTool({
        name: 'project_marker',
        label: 'Project marker',
        description: 'Read marker.txt from this session’s working directory.',
        parameters: Type.Object({}),
        async execute(_id, _input, _signal, _onUpdate, context) {
          const text = await readFile(join(context.cwd, 'marker.txt'), 'utf8');
          return { content: [{ type: 'text', text }], details: {} };
        },
      });
    }],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(cwd),
    thinkingLevel: 'off',
    tools: ['project_marker'],
  });
  return session;
}
