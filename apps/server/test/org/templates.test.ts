import { afterEach, describe, expect, it } from 'vitest';
import { TEMPLATES } from '../../src/org/templates';
import { makeTestApp } from '../helpers/testApp';

const IDS = [
  'general_assistant', 'software_architect', 'frontend_engineer', 'backend_engineer', 'python_engineer', 'ai_engineer', 'researcher',
  'qa_engineer', 'security_engineer', 'devops_engineer', 'project_manager', 'business_analyst', 'marketing_specialist', 'chief_of_staff', 'custom',
];

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

describe('templates', () => {
  it('are exactly the 15 spec templates with every field filled in', () => {
    expect(TEMPLATES.map((x) => x.id)).toEqual(IDS);
    for (const x of TEMPLATES) {
      for (const k of ['id', 'title', 'department', 'instructions', 'permissionProfile', 'autonomy'] as const) {
        expect(x[k].trim(), `${x.id}.${k}`).not.toBe('');
      }
      expect(x.suggestedSkills.length, x.id).toBeGreaterThan(0);
      for (const s of x.suggestedSkills) expect(typeof s === 'string' && s.trim() !== '', `${x.id} skill`).toBe(true);
    }
  });

  it('never grant more than builder, and read-only roles stay read-only', () => {
    for (const x of TEMPLATES) expect(['readonly', 'standard', 'builder'], x.id).toContain(x.permissionProfile);
    const by = (id: string) => TEMPLATES.find((x) => x.id === id)!;
    expect(by('security_engineer').permissionProfile).toBe('readonly');
    expect(['readonly', 'standard']).toContain(by('qa_engineer').permissionProfile);
  });

  it('GET /api/templates lists them', async () => {
    t = await makeTestApp();
    const r = await t.inject('GET', '/api/templates');
    expect(r.statusCode).toBe(200);
    expect(r.json().map((x: { id: string }) => x.id)).toEqual(IDS);
  });

  it('hiring with a templateId applies its fields, and the request still wins on department and model', async () => {
    t = await makeTestApp();
    const r = await t.inject('POST', '/api/employees', { name: 'Sam', role: 'Keeps the code safe', provider: 'mock', templateId: 'security_engineer' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({
      title: 'Security Engineer', permissionProfile: 'readonly', autonomy: 'assisted', departmentName: 'Quality Assurance', role: 'Keeps the code safe',
    });
    expect(r.json().instructions).toContain('security');

    const dep = (await t.inject('POST', '/api/departments', { name: 'Labs' })).json();
    const o = await t.inject('POST', '/api/employees', { name: 'Pat', role: 'x', provider: 'mock', model: 'm1', departmentId: dep.id, templateId: 'researcher', confirmEscalation: true });
    expect(o.json()).toMatchObject({ departmentId: dep.id, model: 'm1', permissionProfile: 'readonly', autonomy: 'autonomous' });
  });

  it('hiring without a template keeps the defaults, and an unknown template is rejected', async () => {
    t = await makeTestApp();
    const r = await t.inject('POST', '/api/employees', { name: 'Al', role: 'Python engineer', provider: 'mock' });
    expect(r.json()).toMatchObject({ title: '', instructions: '', permissionProfile: 'standard', autonomy: 'assisted' });
    const bad = await t.inject('POST', '/api/employees', { name: 'Al', role: 'x', provider: 'mock', templateId: 'nope' });
    expect(bad.statusCode).toBe(400);
  });
});
