import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AppIcon } from '../src/components/AppIcon';
import { DesktopBrandMark } from '../src/components/DesktopBrandMark';
import {
  BrandIcon,
  LightbulbIcon,
  McpIcon,
  ProviderIcon,
  SkillIcon,
  VoiceIcon,
} from '../src/components/DesktopIcons';
import { ModelLogo } from '../src/components/ModelLogo';
import { resolveModelLogo } from '../src/services/modelLogo';

jest.mock('../src/services/modelLogo', () => ({ resolveModelLogo: jest.fn() }));
const resolve = resolveModelLogo as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  resolve.mockResolvedValue(null);
});

it.each([
  ['思维', LightbulbIcon],
  ['语音', VoiceIcon],
  ['模型', BrandIcon],
  ['agents', BrandIcon],
  ['assistants', BrandIcon],
  ['providers', ProviderIcon],
  ['mcp', McpIcon],
  ['skills', SkillIcon],
] as const)('maps %s to the Desktop-aligned icon', async (name, expected) => {
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    root = TestRenderer.create(<AppIcon name={name} />);
  });
  expect(root.root.findByType(expected)).toBeTruthy();
  await act(async () => root.unmount());
});

it('uses the software brand mark as the model logo fallback', async () => {
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    root = TestRenderer.create(<ModelLogo model="provider|model" />);
  });
  expect(root.root.findByType(DesktopBrandMark).props).toMatchObject({
    size: 21,
  });
  await act(async () => root.unmount());
});
