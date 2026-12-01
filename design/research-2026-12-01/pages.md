# A1 Notas: páginas en Markdown, agent-first

Research · 1 diciembre 2026 · Sin cambios de código · Estado: dirección acordada, detalles abiertos

> **Nombre en el código:** `notes` (tablas `notes`, `note_revisions`, `notes_fts`; rutas `/api/notes`; eventos `note`; tools MCP `*_note`), igual que en la app. Donde este documento dice "page", es una nota.

## Principios

1. **Las notas son una herramienta más, no una obligación.** Ninguna tarea necesita una nota y crear una tarea no pasa por una.
2. **La tarea es algo que se completa.** Título, fecha, asignado, prioridad, recurrencia y subtareas siguen igual; la descripción se va. El contexto va en notas.
3. **Markdown es la única fuente de verdad del contenido de una nota.** Así los agentes leen y escriben exactamente lo que ve el humano.
4. **Los agentes son clientes de primera clase.** Cada cambio queda versionado, atribuido y se puede revertir.

## Modelo

- **Tarea**: algo que se completa. Vive en una lista. Puede estar suelta o dentro de una nota.
- **Nota**: título + cuerpo Markdown. Puede contener tareas reales (checkboxes).
- **Lista**: carpeta compartida con tareas sueltas y notas.

Una nota puede estar en una lista o en ninguna:
- **En una lista** → la ven todos los miembros de esa lista. Reutiliza `list_members` + `can()`, las invitaciones, el SSE y `allowedListIds`.
- **Sin proyecto** (`project_id NULL`) → privada, solo la ve quien la creó (diario, ideas, borradores).
- Mover una nota a una lista = compartirla con sus miembros.
- Más adelante, si hace falta: compartir una nota suelta con su propio set de miembros. El modelo no lo impide.

```
Sidebar
├── Hoy / Próximas / Asignadas
├── Notas              ← todas tus notas, con o sin lista
│   ├── Diario               (privada)
│   └── Itinerario           · Viaje a Japón
└── Listas
    └── Viaje a Japón
        ├── ☐ Renovar pasaporte            (tarea suelta)
        └── 📄 Itinerario                  (nota)
              ## Día 1 – Tokio
              Llegamos a Narita 7am…
              - [ ] Reservar hotel 📅 2026-12-05 ^t123   ← tarea real
              - [ ] Comprar JR Pass ^t124
```

La sección "Notas" aparece en el sidebar y en las tabs de iOS solo cuando aporta. Se puede ocultar o mostrar después de la primera nota, para no meter ruido a quien no las usa (a decidir).

## Tareas dentro de notas

Son tareas de verdad: aparecen en Hoy, Próximas, Asignadas y en su lista con la etiqueta "de: Itinerario". Completarlas en cualquier lado las tacha en la nota, en vivo.

**Representación en Markdown** (estilo Obsidian Tasks, legible para humanos y modelos):

```
- [ ] Reservar hotel 📅 2026-12-05 @ana ^t123
- [x] Comprar JR Pass ^t124
```

- `^tN` es el id de la tarea. El editor lo oculta; los agentes lo ven y la skill les indica que lo conserven.
- Fecha y asignado pueden ir inline. El resto (prioridad, recurrencia, subtareas) vive en la tarea y se edita desde su detalle, no desde el Markdown.

**Reconciliación en el server** (único lugar que la hace, en cada escritura de una nota):

| En el Markdown | Efecto |
|---|---|
| `- [ ] texto` sin id | Crea la tarea en la lista de la nota (o en la lista personal si la nota es privada) y agrega `^tN` |
| Línea con id, texto o estado cambiado | Actualiza título y `done` de la tarea |
| Línea con id eliminada | Tarea a la papelera (24 h) + revisión de la nota para deshacer |
| Línea sin id con el mismo texto que una tarea quitada en esa misma escritura | Se reasocia (protege contra agentes que pierden el id) |
| Tarea editada desde fuera (título, completar) | El server reescribe esa línea de la nota y crea una revisión atribuida |

Es el punto más delicado del proyecto. Merece tests E2E propios: dos clientes, un token MCP, ediciones cruzadas, ids perdidos y listas compartidas.

## Las tareas pierden la descripción (`notes`)

Decidido: una tarea es lo que realmente es, algo que se completa. El contexto vive en notas. Esto sale **junto con las notas**, no antes: primero tiene que existir el lugar a donde se mueve la descripción.

**Migración de datos** (una vez, en `db.ts`, dentro de una transacción):
- Cada tarea con `notes` no vacío → nueva nota en la misma lista, con el mismo autor y la misma fecha de creación.
  - Título de la nota = título de la tarea.
  - Cuerpo = el texto de la descripción + una línea `- [ ] Título ^tN` (o `- [x]` si estaba completada).
  - `tasks.page_id` apunta a la nota.
- Las tareas en la papelera también se migran, para que "restaurar" no pierda nada.
- La columna `tasks.notes` queda una versión más (sin leerse ni escribirse) y se elimina en la siguiente, como red de seguridad.

**Sin compatibilidad hacia atrás** (hard cut): el único usuario de iOS es el dueño de la app, que actualiza junto con el server. `notes` desaparece de la API REST, de los esquemas MCP (si llega, la validación lo rechaza con "usá `create_page`"), del App Intent y del URL scheme `a1://new?notes=`.

**Qué se saca de la UI:**
- Web: el campo de notas en `TaskItem`, `TaskDetailPane` y `MobileCapture`; el indicador de notas en las filas; "Copiar como texto" (`ListMenu`) deja de copiar descripciones.
- Web, acciones rápidas (`TaskQuickActions`, commit 709ca98): el chip "Agregar nota / Editar nota" y la acción `notes` del menú de la tarea cambian de significado. Si la tarea está en una nota, pasan a ser **"Abrir nota"**; si no, **"Crear nota"**, que crea una nota en el mismo proyecto con la tarea adentro y la abre. También se actualiza el texto de la preferencia (`prefs.quickActionsHint`).
- iOS: `CaptureSheet` (el campo "Agregá notas…"), `TaskDetailView`, `TaskRow`, `TaskSheets`, el parámetro `notes` del App Intent.
- Búsqueda: `search_tasks` busca solo en títulos. El texto largo se encuentra con `search_pages`.
- En su lugar, las tareas que están en una nota muestran la etiqueta "de: Nombre de la nota", que la abre.

## Modelo de datos

```
pages           id, project_id NULL, owner_id, parent_id NULL, title, icon,
                body_md TEXT, revision INT, created_by, updated_by,
                updated_via_token NULL, created_at, updated_at, deleted_at NULL, position
page_revisions  page_id, revision, body_md, title, author_id, token_id NULL, summary NULL, created_at
pages_fts       FTS5(title, body_md)            -- verificado: funciona en node:sqlite (Node 22.23)
tasks           + page_id NULL                  -- tarea dentro de una nota
```

- El título va fuera del cuerpo: reescribir el cuerpo nunca renombra la nota.
- Sin frontmatter guardado. Al importar o exportar `.md`, los metadatos se convierten a frontmatter y de vuelta.
- `parent_id` desde el día 1 (subpáginas), aunque la UI inicial muestre un solo nivel.
- Límite de ~256 KB por nota.

## Superficie MCP

| Tool | Forma | Notas |
|---|---|---|
| `list_pages` | `projectId?` (o `private`), paginado | Metadatos + extracto |
| `get_page` | → `{title, markdown, revision, updatedBy, updatedVia}` | `withLineNumbers` opcional |
| `search_pages` | FTS5 con snippets | |
| `create_page` | `projectId?`, `title`, `markdown`, `idempotencyKey` | Los checkboxes crean tareas reales |
| `edit_page` | `edits: [{oldText, newText}]`, `baseRevision?` | `oldText` debe aparecer una sola vez; todas o ninguna |
| `append_to_page` | `markdown`, `afterHeading?` | El caso más común (actas, logs, diario) |
| `replace_page` | `markdown`, **`baseRevision` obligatorio** | Si la revisión no coincide, falla y devuelve la actual |
| `delete_page` / `restore_page` | soft-delete 24 h | Las tareas de la nota se borran y se restauran con ella |
| `get_page_history` / `revert_page` | | Deshacer lo que escribió un agente |

- Resources `a1://pages/{id}` (`text/markdown`) y `a1://projects/{id}/pages`.
- `get_task` incluye `pageId` y `pageTitle` para que el agente pueda ir a buscar el contexto.
- Skill `a1-notes`: cuándo usar `append`, `edit` o `replace`, leer antes de editar, conservar los `^tN` y el dialecto soportado. El prompt `capture-from-notes` pasa a crear una nota con las tareas adentro.
- `UNTRUSTED_DATA_NOTE` se extiende a las notas, que son el texto libre más grande de la app.

## Dialecto Markdown

CommonMark + GFM (tablas, task lists, tachado, autolinks) + callouts `> [!NOTE]` + links `a1://tasks/N` y `a1://pages/N`, que se muestran como chips. Fuera de v1: HTML crudo, embeds, matemática, imágenes subidas (solo URLs externas).

## Editor

CodeMirror 6 con live preview (estilo Obsidian/Bear): round-trip sin pérdida, checkboxes clicables, ids ocultos, slash-menu. Se descarta un WYSIWYG tipo Notion porque reformatea el Markdown en cada edición humana y rompe las ediciones por texto de los agentes. iOS: mismo enfoque, nativo (ver "Editor Markdown en iOS").

## Concurrencia

Revisión optimista. Si un agente escribe mientras el humano edita, el SSE avisa: si no hay cambios locales, se recarga; si los hay, se hace un merge de 3 vías por línea en el cliente. Sin CRDT ni cursores en tiempo real en v1.

## Qué NO agregar por ahora

Bases de datos/propiedades tipo Notion, bloques arrastrables, galería de templates, grafo de backlinks, páginas públicas, comentarios inline.

## Plan de implementación

**Contexto:** la app la usan el dueño y su esposa (web + la build de iOS del dueño). No hay clientes viejos que proteger: todo es hard cut. **Lo único intocable son los datos** de la DB de producción.

**Forma de trabajo:** un stack de branches/PRs (cada uno sobre el anterior, reviewable por separado), **probado todo junto y mergeado todo junto**. El renombre va **primero**, así las notas se construyen sobre `projects` desde el día 1 y no queda código mezclado.

1. **Listas → Proyectos (refactor completo, sin cambios de comportamiento)**
   - **DB**: migración con `ALTER TABLE … RENAME` (`lists` → `projects`, `list_members` → `project_members`, `list_prefs` → `project_prefs`, `list_invites` → `project_invites`, `tasks.list_id` → `project_id`, y el resto de columnas `list_id`). En SQLite es instantáneo y no copia datos. Scope `lists:write` → `projects:write`, migrando los tokens y grants OAuth guardados.
   - **Código** (~1160 apariciones de `list_id`/`listId`): `server/`, `shared/`, `web/`, A1Kit y la app iOS (`ListView` → `ProjectView`, `can(user, list, …)` → `can(user, project, …)`…).
   - **API y eventos**: `/api/projects`, SSE `project`, JSON `projectId`, export de datos, rutas web, deep links `a1://`. Sin redirects (los links de invitación viejos pueden romperse).
   - **MCP**: `list_projects`, `create_project`…, `projectId`, `a1://projects/*`, skills y prompts.
   - **Textos** es/en en web, iOS y Siri, y README. Incluye los agregados en 709ca98: "Agrupar por lista" → "Agrupar por proyecto", "Mostrar lista en tareas" → "Mostrar proyecto en tareas", el chip "Mover" de las acciones rápidas, y `groupByList` → `groupByProject` en `SmartView`.
   - **Preferencias locales** (`localStorage`): las claves que digan `list` se renombran leyendo primero la vieja, así nadie pierde "agrupar", el orden elegido o el último proyecto abierto.
2. **Server: notas** — tablas `pages`, `page_revisions`, `pages_fts`, `tasks.page_id`; REST `/api/pages` (CRUD, historial, revert); permisos vía `can()` para notas en proyectos y dueño para privadas; evento SSE `page` (solo metadatos) y notas en `/api/state` (sin el cuerpo); soft-delete de 24 h. Tests: permisos (miembro, ex-miembro, privada), revisiones, conflicto de `baseRevision`.
3. **Server: tareas dentro de notas** — parser de task lines (`shared/`, reutilizable en web), reconciliación al escribir la nota y reescritura de la línea al cambiar la tarea desde fuera. Tests E2E: dos clientes y un token MCP, ids perdidos, completar desde Hoy, borrar la línea, proyecto compartido.
4. **MCP: notas** — tools de notas, resources `a1://pages/*`, skill `a1-notes`, `capture-from-notes` v2, scope `notes:write`, `pageId`/`pageTitle` en tareas.
5. **Web: notas** — sección Notas, notas dentro de cada proyecto, editor CodeMirror con live preview y checkboxes, aviso de "actualizado por X" + merge, etiqueta "de: nota" en las tareas.
6. **iOS: notas** — modelos y API en A1Kit, parser Markdown por línea con tests, editor TextKit 2 con live preview y checkboxes, sección Notas, etiqueta "de: nota" en `TaskRow` y `TaskDetailView`.
7. **Sacar la descripción** — migración de `notes` a notas, quitar la UI en web e iOS, quitar `notes` de la API y del MCP, tests y README.

**Antes de mergear y deployar:**
- Bajar una copia de la DB de producción y correr todas las migraciones (1 y 7) sobre ella en local. Verificar: mismos usuarios, proyectos, miembros, tareas (incluida la papelera), tokens; cada descripción convertida en nota.
- Probar el stack completo junto: web en dos navegadores (las dos cuentas, proyecto compartido), iOS con TestFlight contra un server local o de staging, y un agente por MCP escribiendo notas.
- Backup del archivo SQLite del droplet justo antes del deploy. Si algo sale mal, se vuelve a la imagen anterior + el backup.
- `tasks.notes` se elimina en la misma migración 7, después de copiar su contenido (el backup cubre la red de seguridad).

8. **Después**: importar/exportar `.md`, notas en el export de datos, UI de historial, subpáginas, imágenes, offline para notas, compartir notas sueltas.

## Listas → Proyectos

Con tareas y notas adentro, una lista pasa a ser un contenedor: el nombre "Proyecto" describe mejor lo que es. Todoist es el precedente: llama "proyecto" a todo, incluida la lista del súper.

**Alcance: es un cambio de nombre, no de funcionalidad.** No se agregan estado, fecha límite, progreso ni plantillas de proyecto. Se puede revisar con uso real.

| Capa | Cambio |
|---|---|
| UI web + iOS (es/en) | "Listas" → "Proyectos", "Mis listas" → "Mis proyectos", "Nueva lista" → "Nuevo proyecto", "Ajustes de la lista" → "Ajustes del proyecto", onboarding y textos de auth, Siri/App Intents |
| MCP | **Hard cut**: tools renombradas (`list_projects`, `create_project`, `update_project`, `share_project`…), parámetros `listId` → `projectId`, resources `a1://projects/*` y skills/prompts actualizados. Los clientes MCP vuelven a pedir la lista de tools en cada sesión, así que los agentes conectados se adaptan solos |
| Scopes | `lists:write` → `projects:write`, migrando los tokens y grants guardados |
| DB, código y API | Todo renombrado en el primer paso del plan, conservando los datos |

Sale en el mismo release que las notas: el modelo mental nuevo ("un proyecto tiene tareas y notas") se presenta de una sola vez.

## Decidido

- Las notas son opcionales y aditivas: no usarlas no cambia nada salvo que las tareas ya no tienen descripción.
- Las tareas mantienen subtareas, prioridad y recurrencia, y **pierden la descripción**. Las existentes se migran a notas.
- Las tareas dentro de notas son tareas reales.
- Notas en proyectos (compartidas) o sin proyecto (privadas).
- Las listas pasan a llamarse proyectos (solo nombre, ver arriba).
- "Notas" siempre visible en la navegación, con un estado vacío discreto.
- Al borrar una nota, las tareas que estaban dentro se van con ella; "restaurar" devuelve todo.
- Scope nuevo `notes:write`, sin sumarlo automáticamente a tokens existentes. Las conexiones nuevas lo piden en el consentimiento OAuth.
- **iOS edita Markdown con live preview desde v1**, igual que la web (no texto plano).
- Renombre completo listas → proyectos (DB, código, API, MCP, UI) como primer paso, conservando todos los datos de producción.
- Sin compatibilidad hacia atrás en ningún lado: iOS lo usa solo el dueño y los links de invitación viejos pueden romperse.
- Un solo stack de branches/PRs, probado y mergeado todo junto.
- El chip de nota de las acciones rápidas pasa a ser "Abrir nota" (si la tarea está en una) o "Crear nota" (crea una nota en el mismo proyecto con la tarea adentro).

## Editor Markdown en iOS

Target iOS/macOS 26 y A1Kit sin dependencias. Opciones:

| Opción | Pros | Contras |
|---|---|---|
| **`UITextView` + TextKit 2 con estilos sobre el Markdown (estilo Bear)** ✅ | Nativo (teclado, dictado, selección, accesibilidad); el texto sigue siendo Markdown exacto; los marcadores (`#`, `**`, `- [ ]`) se ven atenuados y los checkboxes se pueden tocar | Hay que escribir el resaltador (parser liviano por línea, compartiendo reglas con el de task lines) |
| CodeMirror en `WKWebView` | Mismo editor que la web, cero divergencia | Se siente web: teclado, scroll y selección peores; justo lo que el rediseño nativo de iOS quiere evitar |
| `TextEditor` con `AttributedString` (SwiftUI, iOS 26) | API nueva y simple | Es rich text, no Markdown: convertir en cada edición trae el mismo problema de fidelidad que un WYSIWYG |

Recomendado: TextKit 2. El parser de Markdown por línea (headings, listas, task lines con `^tN`, énfasis, links `a1://`) vive en A1Kit con tests, y sigue las mismas reglas que el de `shared/` en la web. Los ids `^tN` se ocultan igual que en la web.

## Fuentes

- [Notion MCP: tools de páginas](https://developers.notion.com/guides/mcp/tools-pages-reference)
- [makenotion/notion-mcp-server](https://github.com/makenotion/notion-mcp-server)
- [HackMD: Best Markdown Editors for Your Agents in 2026](https://hackmd.io/blog/2026/06/03/best-markdown-editor-2026)
- [ITNEXT: un editor Markdown donde los agentes escriben en tus notas](https://itnext.io/oops-i-built-a-markdown-editor-that-lets-ai-agents-write-into-my-notes-860a6cc5ec99)
