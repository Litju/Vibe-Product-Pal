import { describe, expect, it } from 'vitest';
import { createDesignSceneArtifact, type DesignSceneArtifactV1 } from '../src';
import type { ImplementationSpecV1 } from '../src/implementation-spec';
import type { SystemDataModel } from '../src/system-data-model';
import { collectDesignGaps, generateClientFiles } from '../src/fullstack/client';
import { generateTestFiles } from '../src/fullstack/tests';
import { contrastRatio, ensureContrast } from '../src/fullstack/client-util';

const model: SystemDataModel = {
  entities: [
    {
      name: 'room',
      plural: 'rooms',
      label: 'Room "north" </script> `tick`',
      description: 'A room.\nWith a second line.',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      brainstormRefs: [],
      invariants: [],
      fields: [
        { name: 'name', label: 'Name {x}', type: 'text', required: true, maxLength: 60 },
        { name: 'capacity', label: 'Capacity', type: 'integer', required: true, min: 1, max: 200 },
      ],
    },
    {
      name: 'booking',
      plural: 'bookings',
      label: 'Booking',
      description: 'A reservation.',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      brainstormRefs: [],
      invariants: [
        {
          kind: 'transitions',
          id: 'flow',
          field: 'status',
          initial: 'open',
          allowed: [{ from: 'open', to: 'closed' }],
          message: 'Forward only.',
        },
      ],
      fields: [
        {
          name: 'room_id',
          label: 'Room',
          type: 'reference',
          required: true,
          references: 'room',
          onDelete: 'restrict',
        },
        {
          name: 'status',
          label: 'Status',
          type: 'enum',
          required: true,
          values: ['open', 'closed'],
        },
        { name: 'starts_on', label: 'Starts on', type: 'date', required: true },
      ],
    },
    {
      name: 'note',
      plural: 'notes',
      label: 'Note',
      description: 'Unscreened.',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      brainstormRefs: [],
      invariants: [],
      fields: [{ name: 'body', label: 'Body', type: 'text', required: false }],
    },
  ],
};

const spec = (
  dataModel: SystemDataModel,
  productName = 'Room </title> "desk"',
): ImplementationSpecV1 =>
  ({
    format: 'vpp-implementation-spec.v1',
    profile: 'fullstack-hono-pglite.v1',
    projectId: 'project-1',
    productName,
    upstream: { brainstormSnapshotId: 'b', systemSnapshotId: 's', designSnapshotId: 'd' },
    specFingerprint: 'fingerprint',
    requirements: [],
    dataModel,
    endpoints: [],
    predicates: [],
    traces: [],
    gaps: [],
  }) as ImplementationSpecV1;

const design = (): DesignSceneArtifactV1 => {
  const scene = createDesignSceneArtifact('project-1', 'snapshot-1', {
    productName: 'Room desk',
    headline: 'Book rooms',
    dataModel: { entities: model.entities.slice(0, 2) },
  });
  return {
    ...scene,
    nodes: [
      ...scene.nodes,
      {
        id: 'overview-free-input',
        screenId: 'screen-overview',
        parentId: 'overview-content',
        order: 30,
        kind: 'Input',
        x: 0,
        y: 900,
        width: 200,
        height: 40,
        label: 'Search',
      },
      {
        id: 'overview-stray',
        screenId: 'screen-overview',
        parentId: 'overview-content',
        order: 31,
        kind: 'Container',
        x: 0,
        y: 950,
        width: 200,
        height: 40,
        binding: { kind: 'collection', entity: 'ghost_table' },
      },
      {
        id: 'overview-odd-colour',
        screenId: 'screen-overview',
        parentId: 'overview-content',
        order: 32,
        kind: 'Text',
        x: 0,
        y: 1000,
        width: 200,
        height: 20,
        text: 'Odd',
        color: 'rebeccapurple',
      },
    ],
  };
};

const fileText = (files: readonly { path: string; content: string }[], path: string): string => {
  const file = files.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error('missing ' + path);
  return file.content;
};

describe('generateClientFiles', () => {
  it('is deterministic and produces the files a React 19 client needs', () => {
    const first = generateClientFiles(spec(model), design());
    const second = generateClientFiles(spec(model), design());
    expect(second).toEqual(first);
    const paths = first.map((file) => file.path);
    for (const required of [
      'index.html',
      'src/main.tsx',
      'src/App.tsx',
      'src/router.ts',
      'src/api.ts',
      'src/styles.css',
      'src/components/FieldInput.tsx',
      'src/entities/rooms.tsx',
      'src/entities/bookings.tsx',
      'src/entities/notes.tsx',
    ])
      expect(paths).toContain(required);
    expect(paths.some((path) => path.startsWith('src/screens/'))).toBe(true);
  });

  it('escapes every user string: the product name, labels and descriptions', () => {
    const files = generateClientFiles(spec(model), design());
    const html = fileText(files, 'index.html');
    expect(html).toContain('<title>Room &lt;/title&gt; &quot;desk&quot;</title>');
    expect(html).not.toContain('</title> "desk"');
    const entity = fileText(files, 'src/entities/rooms.tsx');
    expect(entity).toContain('"Room \\"north\\" </script> `tick` rows"');
    expect(entity).toContain('label: "Name {x}"');
    expect(entity).toContain('/** A room.\nWith a second line. */');
    const app = fileText(files, 'src/App.tsx');
    expect(app).toContain('const PRODUCT_NAME = "Room </title> \\"desk\\"";');
  });

  it('gives every component a unique, valid name', () => {
    const files = generateClientFiles(spec(model), design());
    const names = files
      .filter((file) => file.path.endsWith('.tsx'))
      .flatMap((file) =>
        [...file.content.matchAll(/export function ([A-Za-z0-9_]+)\(/g)].map((match) => match[1]!),
      );
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
  });

  it('ties generated elements back to their design node', () => {
    const files = generateClientFiles(spec(model), design());
    const bookings = fileText(files, 'src/screens/Booking.tsx');
    expect(bookings).toContain('data-node="bookings-list"');
    expect(bookings).toContain('data-screen="screen-bookings"');
  });
});

describe('collectDesignGaps', () => {
  it('reports what a design asks for that the data model cannot provide, and never drops it', () => {
    const gaps = collectDesignGaps(spec(model), design());
    const reasons = gaps.map((gap) => gap.reason);
    expect(reasons.some((reason) => reason.includes('"ghost_table"'))).toBe(true);
    expect(reasons.some((reason) => reason.includes('not bound to data'))).toBe(true);
    expect(reasons.some((reason) => reason.includes('rebeccapurple'))).toBe(true);
    expect(
      reasons.some((reason) => reason.includes('"Note"') && reason.includes('management screen')),
    ).toBe(true);
    expect(gaps.every((gap, index) => gap.id === 'design-gap-' + (index + 1))).toBe(true);
  });

  it('reports a reference to an entity that is not in the model as a system gap', () => {
    const broken: SystemDataModel = {
      entities: [
        {
          ...model.entities[1]!,
          fields: [
            {
              name: 'room_id',
              label: 'Room',
              type: 'reference',
              required: true,
              references: 'missing',
              onDelete: 'restrict',
            },
          ],
        },
      ],
    };
    const gaps = collectDesignGaps(
      spec(broken),
      createDesignSceneArtifact('project-1', 'snapshot-1', { dataModel: broken }),
    );
    expect(gaps).toContainEqual(
      expect.objectContaining({ source: 'system', sourceId: 'booking.room_id' }),
    );
  });

  it('gives an uncovered entity a reachable management screen', () => {
    const files = generateClientFiles(spec(model), design());
    const note =
      files.find((file) => file.path === 'src/screens/Notes.tsx') ??
      files.find((file) => file.content.includes('entities/notes'));
    expect(note).toBeDefined();
    expect(fileText(files, 'src/App.tsx')).toContain('{ to: "/notes", label: "Note" }');
  });
});

describe('contrast correction', () => {
  it('always meets the requested ratio, for any foreground and background', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed % 256;
    };
    const colour = () => ({ r: random(), g: random(), b: random() });
    for (let index = 0; index < 300; index++) {
      const foreground = colour();
      const background = colour();
      const corrected = ensureContrast(foreground, background, 4.5);
      expect(contrastRatio(corrected, background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('leaves a colour that already passes exactly as the design set it', () => {
    const white = { r: 255, g: 255, b: 255 };
    expect(ensureContrast({ r: 0, g: 0, b: 0 }, white, 4.5)).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('never gives a form heading the id of one of its fields', () => {
    const files = generateClientFiles(spec(model), design());
    const forms = files.filter((file) => file.path.startsWith('src/entities/'));
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) {
      // Field ids are uid + '-' + a snake_case name, which can never start with a dash.
      expect(form.content).toContain("<h2 id={uid + '--heading'}>");
      expect(form.content).not.toMatch(/<h2 id=\{uid \+ '-[a-z]/u);
    }
  });

  it('names each form by its own heading', () => {
    for (const { path, content } of generateClientFiles(spec(model), design()))
      if (path.startsWith('src/entities/'))
        expect(content).toContain("aria-labelledby={uid + '--heading'}");
  });

  it('adds a required field a designed form left out, and says so', () => {
    const scene = design();
    const without = {
      ...scene,
      nodes: scene.nodes.filter(
        ({ binding }) => !(binding?.kind === 'field' && binding.field === 'capacity'),
      ),
    };
    const screens = generateClientFiles(spec(model), without)
      .filter(({ path }) => path.startsWith('src/screens/'))
      .map(({ content }) => content)
      .join('');
    expect(screens).toMatch(/RoomForm mode="create" fields=\{\[[^\]]*"capacity"/u);
    expect(
      collectDesignGaps(spec(model), without)
        .map(({ reason }) => reason)
        .join(' '),
    ).toContain('leaves out Capacity');
  });

  it('does not force a required field that has a default into a designed form', () => {
    const withDefault = structuredClone(model) as SystemDataModel;
    Object.assign(withDefault.entities[0]!.fields[1]!, { defaultValue: 4 });
    const scene = design();
    const without = {
      ...scene,
      nodes: scene.nodes.filter(
        ({ binding }) => !(binding?.kind === 'field' && binding.field === 'capacity'),
      ),
    };
    const reasons = collectDesignGaps(spec(withDefault), without).map(({ reason }) => reason);
    expect(reasons.join(' ')).not.toContain('leaves out');
  });

  it('tests navigation at the address the plan names, which the client links to', () => {
    const scene = design();
    const untidy = {
      ...scene,
      screens: scene.screens.map((screen) =>
        screen.route === '/'
          ? { ...screen, route: '/home' }
          : { ...screen, route: `${screen.route}/` },
      ),
    };
    const wanted = {
      ...spec(model),
      predicates: untidy.screens.map((screen) => ({
        id: `ui-navigation:${screen.id}`,
        kind: 'ui-navigation' as const,
        statement: `Navigation reaches "${screen.name}" at ${screen.route}.`,
        requirementIds: [],
        target: screen.id,
      })),
    };
    const client = generateClientFiles(wanted, untidy);
    const ui = generateTestFiles(wanted, client).find(
      ({ path }) => path === 'tests/ui.test.tsx',
    )!.content;
    const targets = [...ui.matchAll(/followLinksTo\(("[^"]*")\)/gu)].map((match) =>
      JSON.parse(match[1]!),
    );
    expect(targets).toContain('/home');
    expect(targets).toContain('/rooms');
    // The start page also shows this screen, but that does not prove a link to its address.
    expect(targets).not.toContain('/');
    expect(client.some(({ content }) => content.includes('to={"/home"}'))).toBe(true);

    // With no button leading there, the header links to it.
    const unlinked = {
      ...untidy,
      nodes: untidy.nodes.map((node) =>
        node.action?.type === 'navigate' && node.action.targetScreenId === untidy.screens[0]!.id
          ? { ...node, action: undefined }
          : node,
      ),
    } as unknown as DesignSceneArtifactV1;
    const app = generateClientFiles(wanted, unlinked).find(({ path }) => path === 'src/App.tsx')!;
    expect(app.content).toContain('{ to: "/home"');
  });

  it('links a screen no button leads to from the header, and only such a screen', () => {
    const headerLinks = (scene: DesignSceneArtifactV1) => {
      const app = generateClientFiles(spec(model), scene).find(
        ({ path }) => path === 'src/App.tsx',
      )!.content;
      return app.slice(app.indexOf('const MANAGEMENT_LINKS'), app.indexOf('function decodePath'));
    };
    const scene = design();
    const target = scene.screens.find(({ route }) => route !== '/')!;
    expect(headerLinks(scene)).not.toContain(JSON.stringify(target.route));
    const unlinked = {
      ...scene,
      nodes: scene.nodes.map((node) =>
        node.action?.type === 'navigate' && node.action.targetScreenId === target.id
          ? { ...node, action: undefined }
          : node,
      ),
    } as unknown as DesignSceneArtifactV1;
    expect(headerLinks(unlinked)).toContain(JSON.stringify(target.route));
  });
});
