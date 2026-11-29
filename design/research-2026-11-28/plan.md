# A1: claridad cotidiana, calidad de herramienta profesional

Research y propuesta · 28 noviembre 2026 · Actualización mobile/PWA: 29 noviembre 2026

## Decisión recomendada

Posicionar A1 como «Un lugar tranquilo para hacer lo que importa, solo o con otros». Tomar de Linear la precisión, de Things la calma y de Notion la apropiación personal. La ventaja propuesta: captura inmediata + colaboración simple + continuidad entre dispositivos. Es una hipótesis de posicionamiento, no una ventaja validada por usuarios.

«Para todos» describe accesibilidad de uso, pero no alcanza como segmento de lanzamiento. Empezaría con personas que alternan tareas personales y listas compartidas con pareja, amigos o equipos pequeños. Validar esos tres contextos antes de ampliar.

**Prioridad de plataforma:** el uso principal será como PWA instalada en el celular. Diseñar y validar primero los flujos táctiles; desktop conserva navegación amplia, teclado y mouse. El modelo de tareas, los estados y la identidad visual son compartidos.

## Alcance y evidencia

Revisión de README, App, SmartView, TaskItem, estilos y estructura del store; investigación de páginas públicas oficiales. No se ejecutó una auditoría visual de la app en navegador ni se midieron tiempos reales. Las referencias son conceptos originales con datos ficticios, no capturas del producto actual. No se modificó código de la aplicación.

## Competencia y referencias

| Referencia | Evidencia consultada | Aplicación a A1 | Límite de la inspiración |
|---|---|---|---|
| [Todoist: captura rápida](https://www.todoist.com/help/todoist/features/use-task-quick-add-in-todoist-va4Lhpzz) | Captura con propiedades y atajos | Un compositor consistente desde cualquier vista; lista y fecha visibles | No exigir sintaxis especial para crear una tarea |
| [Things: producto y pantallas](https://culturedcode.com/things/) | Organización personal, vistas temporales y cuidado de interacción | Hoy legible, separación por espacio y detalles progresivos | Conservar colaboración como protagonista de A1 |
| [TickTick: funciones](https://ticktick.com/features) | Calendario y herramientas adicionales de productividad | Fechas fáciles de entender y acceso rápido | Posponer hábitos, Pomodoro y nuevas vistas hasta validar demanda |
| [Apple Reminders: compartir y asignar](https://support.apple.com/en-md/105124) | Listas compartidas y responsables | Compartir desde el encabezado, personas identificables | No asumir que todos pertenecen al mismo ecosistema |
| [Linear: rediseño 2026](https://linear.app/now/behind-the-latest-design-refresh) | Consistencia de encabezados, navegación y jerarquía | Acciones predecibles, neutrales, densidad controlada | Evitar vocabulario y estructura de gestión de ingeniería |
| [Notion: proyectos y tareas](https://www.notion.com/help/guides/getting-started-with-projects-and-tasks) | Tareas conectadas con proyectos y documentos | Identidad de listas y notas accesibles dentro de contexto | No convertir el primer uso en diseño de bases de datos |

Las decisiones de la tercera y cuarta columna son interpretación de diseño, no resultados de un benchmark cuantitativo. Los enlaces de Things y Linear incluyen referencias visuales oficiales.

## Diagnóstico de A1

- Ya existen cambios optimistas, SSE, cache y outbox offline: preservar y hacer comprensible esa continuidad. Offline no es una función nueva a construir desde cero.
- App devuelve null durante carga y los límites Suspense usan fallback null: diseñar una estructura estable mientras carga para evitar superficies vacías.
- SmartView agrupa filas dentro de Cards y TaskItem reúne fecha, notas, lista y autor. Probar filas más livianas y metadatos secundarios contextualizados; mantener responsables y fechas cuando importan.
- El título edita inline y las notas tienen otro flujo. Unificar reglas de edición y ofrecer detalle lateral como mejora posterior, conservando captura rápida.
- La navegación móvil usa un drawer lateral. Probar acceso persistente a Hoy, Listas y Buscar, con captura al alcance del pulgar; conservar acceso a Próximas y Asignadas dentro de Listas.
- Hay textos ingleses en vistas y acciones: completar español/inglés de extremo a extremo antes de vender universalidad.
- La base visual usa neutrales de shadcn y UI SDK. Definir identidad con tipografía, espaciado y estados consistentes antes de añadir decoración.
- El README menciona ~225 KB gzip, pero no es una medición de esta revisión. Medir build actual. El store global merece perfilado de renders; no asumir un cuello de botella sin evidencia.

## Sistema visual propuesto

Dirección «calma precisa»: superficies marfil y blanco, tinta cálida, acento azul contenido en selección/foco. Oscuro carbón, elevación por tonos, sin brillos. Mantener tokens semánticos; colores de lista no deben competir con estados.

Tipografía de sistema para una primera carga liviana. Cuerpo 14–15 px desktop, 16 px móvil; metadatos 12–13 px desktop y 15 px móvil. Títulos 24–28 px. Espaciado en múltiplos de 4, radios 8/12, controles 36 px desktop y área táctil mínima 44 px. Contraste de texto normal ≥4.5:1, foco visible y estados distinguibles sin depender del color.

Sidebar desktop 224–240 px; contenido de lectura 720–800 px; filas abiertas con divisores sutiles, sin una tarjeta por tarea. Una acción principal por superficie. Hover ayuda, nunca es el único acceso. Animaciones 150–220 ms en transform/opacity; reduced-motion; no retrasar el resultado de una acción para terminar una animación.

## Flujos prioritarios

1. **Capturar:** botón visible y atajo; título primero, lista y fecha como controles opcionales. Enter guarda; mantener foco para continuar. Lenguaje natural es una extensión posterior con confirmación explícita de la fecha interpretada.
2. **Elegir qué hacer:** Hoy como punto de partida sugerido, respetando la preferencia existente. Vencidas en sección separada, sin culpa ni contadores gigantes. No confundir vencimiento con prioridad.
3. **Completar:** respuesta visual inmediata, salida suave sin mover el objetivo bajo el cursor y deshacer accesible. Error revierte con explicación y opción de reintentar.
4. **Compartir:** nombre de lista, miembros y acción Compartir juntos. Invitación muestra destino y permisos. Probar enlace recibido, aceptación y colaboración en dos dispositivos.
5. **Volver sin conexión:** contenido cacheado visible; «2 cambios pendientes» solo cuando corresponde. Reintento conserva borrador y distingue guardado local de sincronizado.
6. **Primer uso:** probar sin cuenta ya existe; dejar crear la primera tarea sin tour obligatorio. Sugerencias de listas opcionales, sin insertar tareas ficticias como si fueran del usuario.

## PWA móvil: interacción y sensación de app

Esta sección pasa a ser parte del núcleo del plan. Su objetivo es que abrir, capturar y completar se sientan inmediatos y cómodos con una mano. Los gestos son atajos de acciones visibles, nunca requisitos para usar la app.

### Navegación y ergonomía

- Barra inferior persistente: **Hoy · Listas · Buscar**. Próximas y Asignadas siguen accesibles desde Listas. Acción **Nueva tarea** próxima al pulgar y separada de los destinos de navegación; no duplicar acciones principales.
- Conservar posición de scroll y contexto al cambiar de vista y volver. Atrás cierra primero el detalle o sheet y después vuelve a la vista anterior; integrar historial sin atrapar al usuario ni interferir con los gestos del sistema.
- Tocar una fila abre detalle; tocar su checkbox completa. En móvil, editar el título ocurre dentro del detalle para evitar abrir el teclado accidentalmente al consultar una tarea. Desktop conserva edición rápida y atajos.
- Áreas táctiles de al menos 44 × 44 CSS px, preferentemente 48 para acciones frecuentes; sin superposición de áreas. Márgenes laterales 20 px, texto de tareas 16 px, campos ≥16 px y metadatos legibles. Permitir zoom y tamaños de texto ampliados.
- Usar safe areas para encabezado, barra inferior, sheets y mensajes. Ninguna tarea queda detrás de controles fijos. No asumir que un ancho pequeño equivale a touch: contemplar tablets y dispositivos con mouse y pantalla táctil.

### Contrato de gestos propuesto

| Acción | Interacción táctil | Alternativa visible y reglas |
|---|---|---|
| Completar | Swipe hacia la derecha revela «Completar»; en la primera versión se confirma tocando la acción | Checkbox siempre disponible. Deshacer visible y accesible. Posponer ejecución directa por swipe largo hasta validar errores |
| Reprogramar | Swipe hacia la izquierda revela «Fecha» | Mismo comando en detalle y menú. Abre selector inferior; no asigna una fecha arbitraria |
| Ver acciones | Pulsación prolongada de ~450 ms abre menú contextual | Botón «Más» visible en touch. Cancelar si empieza scroll; no activar sobre enlaces ni campos |
| Reordenar | Arrastre desde handle en modo «Ordenar», con autoscroll controlado | «Mover arriba/abajo» accesible. Solo en listas con orden manual; no contradice orden por fecha en Hoy |
| Cerrar un sheet | Arrastrar hacia abajo desde el handle; desde el cuerpo solo si está arriba de su scroll | Botón Cerrar accesible y Atrás. Cancelar vuelve al estado inicial. Conservar borrador sin guardarlo como tarea |

Primera entrega: taps, sheets y swipes de revelar acciones. Pulsación prolongada y reordenado táctil avanzado van después de comprobar que no empeoran scroll, selección de texto ni accesibilidad.

**Arbitraje de gestos:** mantener el desplazamiento vertical nativo. Tomar un swipe solo cuando haya intención horizontal clara (punto de partida: >12 px y desplazamiento horizontal >1.5× el vertical; ajustar en teléfonos). No capturar los bordes reservados al sistema. Un swipe incompleto vuelve sin ejecutar; `pointercancel` cancela. Solo una fila puede quedar abierta. Evitar bloquear eventos o selección en toda la página; restringirlo a controles y handles. No añadir pull-to-refresh inicialmente: la sincronización ya es en vivo; ofrecer Reintentar ante un fallo.

### Sheets, teclado y feedback

- Crear, fecha y responsables usan sheets inferiores; detalle largo puede ocupar la pantalla. Evitar sheets apilados: reemplazar contenido con una vuelta clara.
- Captura abre el teclado como consecuencia del toque en Nueva tarea; no al iniciar la app. Campo y acción Agregar permanecen visibles al cambiar la altura del teclado. Probar teclado predictivo, dictado, emoji, selección de texto y composición de caracteres.
- Guardar el borrador localmente por usuario y contexto; restaurarlo al cerrar/volver. Borrarlo al enviar o descartar explícitamente. No mezclar borradores al cambiar de cuenta.
- Usar viewport dinámico y comprobar el viewport visible con teclado: `100dvh` por sí solo no resuelve todos los comportamientos. Evitar que scroll del sheet mueva el contenido de atrás.
- Feedback de presión inmediato; gestos siguen al dedo sin transición retardada. Al soltar, retorno corto; sheets ~220–300 ms, salidas más rápidas. Respetar reduced-motion y no animar cada cambio remoto.
- Feedback visual suficiente por sí mismo. Háptica opcional solo si la plataforma la permite y después de comprobar soporte; no prometer vibración uniforme entre iPhone y Android.
- Deshacer queda sobre teclado/barra inferior cuando corresponde, anunciado sin robar foco; la misma acción sigue disponible desde tareas completadas. No depender de un mensaje efímero para recuperar una acción.

### Ciclo de vida de una PWA

- Revisar manifest, iconos, nombre, modo standalone y colores de apertura. Mantener apariencia coherente entre icono, arranque y primera pantalla. [Diseño de PWA](https://web.dev/learn/pwa/app-design).
- Sugerir instalación después de que la persona experimente valor, con instrucciones según plataforma; poder descartarla. Los mecanismos de instalación varían por navegador: no asumir un prompt universal. [Instalación](https://web.dev/learn/pwa/installation).
- Pedir notificaciones cuando el usuario active una función que las necesite, explicando su utilidad. En iOS/iPadOS, comprobar condiciones de instalación y soporte; WebKit documenta el permiso de Web Push para apps de pantalla de inicio tras una interacción directa. [Web Push en WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
- Al volver del background, mostrar cache y contexto rápidamente y reconciliar datos sin saltos. Preservar tareas pendientes y borradores ante cierre del proceso; verificar el outbox existente, duplicados, errores y expiración de sesión.
- No depender de una conexión SSE activa ni de ejecución continua en background. Revalidar al recuperar visibilidad y conexión. Mostrar guardado local y sincronizado como estados distintos.
- Actualizaciones del service worker sin recarga durante escritura o envío: ofrecer actualizar en un momento seguro, conservar pendientes y probar compatibilidad de cache/outbox entre versiones.
- Probar enlaces de invitación y notificaciones que abren una lista o tarea, tanto desde la PWA como desde navegador. Si falta sesión, retomar el destino después de autenticar. No asumir almacenamiento o sesión compartidos entre ambos contextos.

### Pruebas y criterios de salida móviles

- Matriz mínima: iPhone de pantalla pequeña y grande, Android de gama media; Safari/Chrome y PWA instalada; versión actual y mínima que el producto decida soportar. Pruebas físicas además de emulación.
- Completar, reprogramar, crear y compartir con una mano; 20 desplazamientos verticales seguidos sin activaciones involuntarias. Medir cancelaciones, errores de gesto y capacidad de encontrar la alternativa visible.
- Probar VoiceOver/TalkBack, texto ampliado, reduced-motion y teclado externo. Todos los comandos deben funcionar sin gestos personalizados.
- Probar apertura fría, reanudación, teclado abierto, orientación, modo avión, reconexión, app cerrada por el sistema y actualización con borrador pendiente. Cero pérdida o duplicación en esos escenarios de prueba.
- Objetivo de feedback local p95 <100 ms en el teléfono de referencia. Perfilar scroll y arrastres buscando estabilidad al refresco del dispositivo (presupuesto orientativo de ~16.7 ms por frame a 60 Hz); no basta con medir carga inicial.
- La ronda de usabilidad se hace mayoritariamente en teléfonos. Mantener una comprobación desktop de los mismos flujos y de atajos; definir el reparto de participantes al reclutar.

### Próxima iteración de referencias

La referencia móvil existente ilustra captura, pero todavía no representa ni verifica estos gestos. Antes de implementar, ampliar el prototipo con: navegación inferior, fila en reposo/swipe parcial/acción revelada, completar y deshacer, sheet a medio arrastrar, captura con teclado, reordenado y estado offline. Validarlo en teléfono real; un mockup estático no demuestra el feel ni el manejo correcto de gestos.

## Secuencia de ejecución propuesta

Estimación orientativa para una persona de diseño y una de frontend; ajustar después de medir y probar.

| Etapa | Alcance | Entregable y criterio de salida |
|---|---|---|
| 0 · 2–3 días | Baseline móvil y tareas de usuario | iPhone y Android reales, instalada y navegador; carga, teclado, scroll y reanudación; baseline desktop |
| 1 · 3–5 días | Tokens y navegación móvil primero | Barra inferior, safe areas, filas táctiles y estados; adaptación desktop, light/dark y accesibilidad |
| 2 · 5–7 días | Hoy, captura, sheets y gestos básicos | Crear con teclado abierto, completar y reprogramar con una mano; gestos cancelables y borrador persistente |
| 3 · 4–6 días | Compartir y ciclo de vida PWA | Instalación, invitación, offline, reanudación y actualización segura; prueba con dos usuarios y teléfonos reales |
| 4 · 3–5 días | Performance y pulido | Presupuestos medidos, prueba de usabilidad, correcciones y salida gradual |

Dependencias: instrumentación antes de optimizar; tokens antes de extender pantallas; validación de captura antes de sumar lenguaje natural. Evitar en este ciclo calendario completo, editor de bloques, dashboards, gamificación y rediseño del backend sin evidencia.

## Performance como parte del diseño

Objetivos propuestos, no mediciones actuales:

- Core Web Vitals p75: LCP ≤2.5 s, INP ≤200 ms, CLS ≤0.1, segmentados por móvil/desktop. [Fuente de umbrales](https://web.dev/articles/vitals).
- Feedback local de completar/crear: p95 <100 ms; navegación con datos cacheados p95 <150 ms. Medir separadamente confirmación del servidor y sincronización remota.
- Sincronización entre dos clientes: objetivo p95 <1 s con red estable y región definida. No prometerlo offline.
- Medir 100, 1.000 y 10.000 tareas con CPU limitada y red móvil. Perfilar antes de memoizar, dividir suscripciones o virtualizar; si se virtualiza, conservar teclado y lector de pantalla.
- Presupuesto de JS inicial: empezar sin regresión frente al build medido y explorar ≤180 KB gzip como objetivo, condicionado al análisis de dependencias. Mantener rutas poco usadas diferidas.
- Evitar fuentes remotas bloqueantes, blur grande y animaciones de layout. Reservar geometría durante carga; no ocultar latencia con un spinner infinito.

## Validación y criterio comercial

Primera ronda: 6–8 personas de los contextos propuestos, incluyendo baja familiaridad técnica. Tareas: crear, reprogramar, encontrar, compartir y recuperar un cambio offline. Objetivos: ≥90% de éxito sin ayuda; primera tarea en <30 s; compartir en <60 s; registrar errores, dudas y tiempo. Con esa muestra los porcentajes son orientación, no significancia estadística.

Comparar variante actual y propuesta con orden alternado; preguntar después cuál se siente más clara, confiable y rápida y por qué. El gusto visual no reemplaza éxito de tareas. En una beta mayor observar activación (primera tarea completada), uso de listas compartidas y retención semanal con cohortes comparables; fijar metas después del baseline.

No se puede certificar «la mejor» por un research de escritorio. Sí convertir la aspiración en un estándar verificable: claridad sin tutorial, respuesta inmediata, colaboración confiable y consistencia en cada estado.

## Referencias entregadas

`concepts.html` contiene una dirección coherente en Hoy desktop, lista compartida en oscuro y captura móvil. Permite completar tareas de ejemplo, cambiar de vista y abrir captura. Es un prototipo visual de alcance acotado; no conecta datos ni reproduce la app. Los controles no funcionales son referencia compositiva. El detalle lateral y el lenguaje natural quedan para otra iteración.
