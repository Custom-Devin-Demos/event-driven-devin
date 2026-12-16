/* global describe, expect, jest, test, beforeEach */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn().mockResolvedValue(undefined),
}));

const { createSessionAndAlert } = require('../app/services/devin-session');
const { publishModel, getWorkspace, getModel, resetPublishing } = require('../app/services/verticals/4c0bd211');

describe('SAS Model Manager publish (4c0bd211)', () => {
  beforeEach(() => createSessionAndAlert.mockClear());

  test('publishing the ONNX champion crashes packaging and alerts', async () => {
    await expect(publishModel({ modelId: 'fraud-gb-onnx', destinationId: 'maslocal', devinOrgId: 'org_x' })).rejects.toThrow(TypeError);
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ customer: '4c0bd211', devinOrgId: 'org_x' }));
  });

  test('reports off keeps the failure but skips the alert', async () => {
    await expect(publishModel({ modelId: 'fraud-gb-onnx', destinationId: 'maslocal', alertsSuppressed: true })).rejects.toThrow(TypeError);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('a DS2 model publishes, per demo browser', async () => {
    const result = await publishModel({ modelId: 'hmeq-gb', destinationId: 'maslocal', demoId: 't1' });
    expect(result).toMatchObject({ success: true, status: 'Published successfully', runtime: 'DS2' });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(getModel('hmeq-gb', 't1').published.destination).toBe('maslocal');
    expect(getModel('hmeq-gb', 'other').published).toBeNull();
    resetPublishing('t1');
    expect(getModel('hmeq-gb', 't1').published).toBeNull();
  });

  test('an unsupported destination is a validation error, not an incident', async () => {
    await expect(publishModel({ modelId: 'fraud-logit-py', destinationId: 'cas_public' })).rejects.toMatchObject({ name: 'ValidationError' });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('workspace exposes projects, models with monitoring history, and destinations', () => {
    const ws = getWorkspace('fresh');
    expect(ws.projects).toHaveLength(4);
    expect(ws.projects.find((p) => p.id === 'card-fraud')).toMatchObject({ modelCount: 3, publishedCount: 1 });
    expect(ws.models.find((m) => m.id === 'fraud-gb-onnx').monitoring).toHaveLength(4);
    expect(ws.destinations.map((d) => d.id)).toContain('maslocal');
  });
});
