import { newId } from '@simployees/shared';
import { ApiError, invalid, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { getEmployee } from '../org/repo';
import { getProject, listProjects, now, type Project } from '../tasks/repo';

export interface ProjectMember { employeeId: string; role: string }
export interface NewProject {
  name: string; description?: string; objective?: string; kind?: 'code' | 'general'; defaultBranch?: string;
  testCommand?: string | null; members?: ProjectMember[];
}
export interface ProjectPatch {
  name?: string; description?: string; objective?: string; kind?: 'code' | 'general'; defaultBranch?: string;
  testCommand?: string | null; status?: 'active' | 'archived'; protectedBranches?: string[]; members?: ProjectMember[];
}

const COLS: Record<string, string> = {
  name: 'name', description: 'description', objective: 'objective', kind: 'kind', defaultBranch: 'default_branch',
  testCommand: 'test_command', status: 'status',
};

/**
 * Projects and their members. The CEO creates and edits them (agents have no project tool). The repository path
 * is set only by connecting (GitService.connect), never by a plain create or edit.
 */
export class ProjectService {
  constructor(private ctx: AppContext) {}

  private get db() { return this.ctx.db; }

  list(): Project[] { return listProjects(this.db); }

  get(id: string): Project {
    const p = getProject(this.db, id);
    if (!p) throw notFound('project');
    return p;
  }

  /** Every dependency edge between tasks of the project (for the dependency graph). */
  dependencies(id: string): { taskId: string; dependsOnId: string }[] {
    this.get(id);
    return this.db.raw.prepare(
      'SELECT d.task_id AS taskId, d.depends_on_id AS dependsOnId FROM task_deps d JOIN tasks t ON t.id = d.task_id WHERE t.project_id = ? ORDER BY d.rowid',
    ).all(id) as { taskId: string; dependsOnId: string }[];
  }

  /** Throws 409 when the project is archived: no new work goes into it. */
  assertActive(id: string): Project {
    const p = this.get(id);
    if (p.status === 'archived') throw new ApiError(409, 'conflict', `The project "${p.name}" is archived.`);
    return p;
  }

  private setMembers(projectId: string, members: ProjectMember[]): void {
    this.db.raw.prepare('DELETE FROM project_members WHERE project_id = ?').run(projectId);
    for (const m of members) {
      if (!getEmployee(this.db, m.employeeId)) throw invalid(`employee ${m.employeeId} not found`);
      this.db.raw.prepare('INSERT OR REPLACE INTO project_members (project_id, employee_id, role) VALUES (?,?,?)').run(projectId, m.employeeId, m.role);
    }
  }

  create(b: NewProject): Project {
    const id = newId('prj');
    this.db.tx(() => {
      this.db.raw.prepare(
        `INSERT INTO projects (id, name, description, objective, kind, default_branch, test_command, status, created_at)
         VALUES (?,?,?,?,?,?,?, 'active', ?)`,
      ).run(id, b.name, b.description ?? '', b.objective ?? '', b.kind ?? 'general', b.defaultBranch ?? 'main', b.testCommand ?? null, now());
      this.setMembers(id, b.members ?? []);
      audit(this.db, 'ceo', 'project.create', id, { name: b.name });
    });
    return this.get(id);
  }

  update(id: string, patch: ProjectPatch): Project {
    this.get(id);
    const { members, protectedBranches, ...p } = patch;
    this.db.tx(() => {
      for (const [k, v] of Object.entries(p)) this.db.raw.prepare(`UPDATE projects SET ${COLS[k]} = ? WHERE id = ?`).run(v ?? null, id);
      if (p.status) this.db.raw.prepare('UPDATE projects SET archived_at = ? WHERE id = ?').run(p.status === 'archived' ? now() : null, id);
      if (protectedBranches) this.db.raw.prepare('UPDATE projects SET protected_branches = ? WHERE id = ?').run(JSON.stringify([...new Set(protectedBranches)]), id);
      if (members) this.setMembers(id, members);
      audit(this.db, 'ceo', 'project.update', id, { fields: Object.keys(patch).filter((k) => k !== 'members'), members: !!members });
    });
    return this.get(id);
  }
}
