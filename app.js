/* AnotaNotas — app.js
 * Carga un MusicXML/MXL, lo renderiza con OSMD y dibuja el nombre
 * de cada nota (clave de sol) como etiqueta SVG junto a su cabeza.
 *
 * Nota: OSMD re-renderiza el SVG en varias situaciones (p. ej. con
 * autoResize). Por eso las etiquetas viven en una capa propia que se
 * reconstruye con annotate() después de CADA render.
 */

(function () {
  "use strict";

  var osmd = null;
  var currentZoom = 1;
  var annotatedCount = 0;
  var skippedCount = 0;

  var ES_NAMES = { C: "Do", D: "Re", E: "Mi", F: "Fa", G: "Sol", A: "La", B: "Si" };
  var EN_NAMES = { C: "C", D: "D", E: "E", F: "F", G: "G", A: "A", B: "B" };

  var ACC_SUFFIX = {
    0: "#",   // SHARP
    1: "b",   // FLAT
    2: "",    // NONE
    3: "♮",   // NATURAL
    4: "x",   // DOUBLESHARP
    5: "bb",  // DOUBLEFLAT
    6: "###", // TRIPLESHARP
    7: "bbb"  // TRIPLEFLAT
  };

  var fileInput = document.getElementById("file-input");
  var librarySelect = document.getElementById("library-select");
  var langSelect = document.getElementById("lang-select");
  var octaveCheck = document.getElementById("octave-check");
  var guideCheck = document.getElementById("guide-check");
  var lyricsLabel = document.getElementById("lyrics-label");
  var lyricsCheck = document.getElementById("lyrics-check");
  var zoomInBtn = document.getElementById("zoom-in");
  var zoomOutBtn = document.getElementById("zoom-out");
  var printBtn = document.getElementById("print-btn");
  var svgBtn = document.getElementById("svg-btn");
  var infoBox = document.getElementById("info");
  var container = document.getElementById("osmd-container");

  function showInfo(text, isError) {
    infoBox.hidden = false;
    infoBox.textContent = text;
    infoBox.classList.toggle("error", !!isError);
  }

  function clearInfo() {
    infoBox.hidden = true;
    infoBox.textContent = "";
  }

  function noteName(fundamentalLetter, accidentalEnum, lang, showOctave, octave) {
    var base = lang === "en" ? EN_NAMES[fundamentalLetter] : ES_NAMES[fundamentalLetter];
    var suffix = ACC_SUFFIX[accidentalEnum] !== undefined ? ACC_SUFFIX[accidentalEnum] : "";
    var name = base + suffix;
    if (showOctave) {
      name += octave;
    }
    if (lang === "both") {
      var en = EN_NAMES[fundamentalLetter] + suffix + (showOctave ? octave : "");
      name += " / " + en;
    }
    return name;
  }

  // Accidental efectivo: el explícito de la nota, o el de la armadura si no hay.
  function effectiveAccidental(note, keyInstruction) {
    var pitch = note.Pitch;
    var acc = pitch.Accidental;
    var Acc = window.opensheetmusicdisplay.AccidentalEnum;
    if (acc === Acc.NONE && keyInstruction && keyInstruction.willAlterateNote) {
      try {
        if (keyInstruction.willAlterateNote(pitch.FundamentalNote)) {
          acc = keyInstruction.getAlterationForPitch(pitch);
        }
      } catch (e) { /* sin armadura: se deja sin alterar */ }
    }
    return acc;
  }

  function rootSvgOf(el) {
    if (el.closest) {
      return el.closest("svg");
    }
    var node = el;
    while (node && node.nodeName !== "svg") {
      node = node.parentNode;
    }
    return node;
  }

  // Convierte coordenadas de pantalla a coordenadas del SVG raíz.
  function toSvgCoords(rootSvg, clientX, clientY) {
    var pt = rootSvg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    var ctm = rootSvg.getScreenCTM();
    if (!ctm) {
      return { x: clientX, y: clientY };
    }
    var p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  function renderAndAnnotate() {
    if (!osmd) {
      return;
    }
    osmd.render();
    annotate();
  }

  function annotate() {
    if (!osmd || !osmd.Sheet) {
      return;
    }
    var lang = langSelect.value;
    var showOctave = octaveCheck.checked;
    var showGuides = guideCheck.checked;
    var showLyrics = lyricsCheck.checked;
    var OSMD = window.opensheetmusicdisplay;
    var ClefEnum = OSMD.ClefEnum;

    // Limpia la capa de etiquetas anterior (el render la habría borrado ya,
    // pero esto cubre re-anotados por cambio de idioma/posición).
    var oldLayers = container.querySelectorAll("g.note-label-layer");
    for (var i = 0; i < oldLayers.length; i++) {
      oldLayers[i].remove();
    }

    // Letra (lyrics): se detecta por el modelo (nodos SVG de letra reales).
    // La casilla "Mostrar letra" solo aparece si la partitura tiene letra.
    var lyricsNodes = [];
    try {
      var gsheet = osmd.GraphicSheet;
      if (gsheet && gsheet.MusicPages) {
        for (var pi2 = 0; pi2 < gsheet.MusicPages.length; pi2++) {
          var systems = gsheet.MusicPages[pi2].MusicSystems || [];
          for (var si2 = 0; si2 < systems.length; si2++) {
            var lines = systems[si2].StaffLines || [];
            for (var sli = 0; sli < lines.length; sli++) {
              var measures = lines[sli].Measures || [];
              for (var mi = 0; mi < measures.length; mi++) {
                var entries = measures[mi].staffEntries || [];
                for (var ei = 0; ei < entries.length; ei++) {
                  var lentries = entries[ei].LyricsEntries || [];
                  for (var le2 = 0; le2 < lentries.length; le2++) {
                    var gl = lentries[le2].GraphicalLabel;
                    var node = gl && gl.SVGNode;
                    if (node && lyricsNodes.indexOf(node) === -1) {
                      lyricsNodes.push(node);
                    }
                  }
                }
              }
            }
          }
        }
      }
    } catch (e) { /* sin letra detectable */ }

    annotatedCount = 0;
    skippedCount = 0;
    var trebleCount = 0;
    var bassCount = 0;
    var overlays = new Map();

    function overlayFor(rootSvg) {
      var layer = overlays.get(rootSvg);
      if (!layer) {
        layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
        layer.setAttribute("class", "note-label-layer");
        rootSvg.appendChild(layer);
        overlays.set(rootSvg, layer);
      }
      return layer;
    }

    var cursor = osmd.cursor;
    cursor.reset();
    var keyByStaff = {};
    var guard = 0;

    // Candidatos recogidos primero; colocación después (necesita medir solapes).
    var items = [];

    while (!cursor.Iterator.EndReached && guard++ < 20000) {
      var voiceEntries = cursor.Iterator.CurrentVoiceEntries;
      for (var vi = 0; vi < voiceEntries.length; vi++) {
        var ve = voiceEntries[vi];
        var staffEntry = ve.ParentSourceStaffEntry;
        if (!staffEntry) {
          continue;
        }
        var staff = staffEntry.ParentStaff;
        var staffId = staff ? staff.idInMusicSheet : 0;
        var measure = staffEntry.parentMeasure ||
          (staffEntry.VerticalContainerParent && staffEntry.VerticalContainerParent.ParentMeasure);
        if (measure && measure.getKeyInstruction) {
          try {
            var key = measure.getKeyInstruction(staffId);
            if (key) {
              keyByStaff[staffId] = key;
            }
          } catch (e) { /* sin armadura accesible */ }
        }
        var activeKey = keyByStaff[staffId];

        for (var ni = 0; ni < ve.Notes.length; ni++) {
          var note = ve.Notes[ni];
          if (!note || !note.Pitch || (note.isRest && note.isRest())) {
            continue;
          }
          var gNote = null;
          try {
            gNote = osmd.EngravingRules.GNote(note);
          } catch (e) {
            gNote = null;
          }
          if (!gNote) {
            continue;
          }
          var clef = null;
          try {
            clef = gNote.Clef ? gNote.Clef() : null;
          } catch (e) {
            clef = null;
          }
          var isTreble = !clef || (clef.ClefType !== undefined && clef.ClefType === ClefEnum.G);
          var isBass = !!(clef && clef.ClefType !== undefined && clef.ClefType === ClefEnum.F);
          if (!isTreble && !isBass) {
            skippedCount++;
            continue;
          }
          var svgEl = null;
          try {
            svgEl = gNote.getSVGGElement ? gNote.getSVGGElement() : null;
          } catch (e) {
            svgEl = null;
          }
          if (!svgEl) {
            continue;
          }
          var rootSvg = rootSvgOf(svgEl);
          if (!rootSvg) {
            continue;
          }
          var letter = OSMD.Pitch.getNoteEnumString(note.Pitch.FundamentalNote);
          var acc = effectiveAccidental(note, activeKey);
          var octave = note.Pitch.Octave + OSMD.Pitch.OctaveXmlDifference;
          var label = noteName(letter, acc, lang, showOctave, octave);
          items.push({ svgEl: svgEl, rootSvg: rootSvg, label: label, staffKind: isBass ? "bass" : "treble" });
          annotatedCount++;
          if (isBass) {
            bassCount++;
          } else {
            trebleCount++;
          }
        }
      }
      cursor.next();
    }

    // Agrupa por acorde (mismo g.vf-note): las cabezas de un acorde comparten
    // plica y deben apilarse en vertical en vez de solaparse.
    var groups = new Map();
    items.forEach(function (it) {
      var vfNote = it.svgEl.querySelector ? it.svgEl.querySelector(".vf-note") : null;
      var headEl = vfNote ? vfNote.querySelector(".vf-notehead") : null;
      var groupKey = vfNote || it.svgEl;
      if (!groups.has(groupKey)) {
        groups.set(groupKey, { vfNote: vfNote, rootSvg: it.rootSvg, notes: [], staffKind: it.staffKind });
      }
      groups.get(groupKey).notes.push({ item: it, headEl: headEl });
    });

    // Posición inicial de cada etiqueta: las de clave de sol van ARRIBA de
    // su pentagrama y las de clave de fa ABAJO. La colocación fina por
    // filas se hace más adelante con la geometría de cada pentagrama.
    var placed = [];
    groups.forEach(function (group) {
      var above = group.staffKind !== "bass";
      // Ordena las cabezas del acorde de abajo a arriba (la más grave
      // queda en la fila más cercana al pentagrama).
      var withPos = group.notes.map(function (n) {
        var r = null;
        try {
          r = (n.headEl || n.item.svgEl).getBoundingClientRect();
        } catch (e) { /* sin medida */ }
        return { n: n, rect: r, midY: r ? r.top + r.height / 2 : 0 };
      }).sort(function (a, b) {
        return b.midY - a.midY;
      });
      withPos.forEach(function (entry, idx) {
        var r = entry.rect || entry.n.item.svgEl.getBoundingClientRect();
        var cx = r.left + r.width / 2;
        var cy = above ? r.top - 8 - idx * 16 : r.bottom + 24 + idx * 16;
        var p = toSvgCoords(group.rootSvg, cx, cy);
        placed.push({
          rootSvg: group.rootSvg, x: p.x, y: p.y, label: entry.n.item.label,
          above: above, staffKind: group.staffKind, anchorRect: r,
          // Ancho real estimado del texto (font 13px negrita ≈ 7.4px/char):
          // evita contar como choque etiquetas que en realidad no se tocan.
          w: Math.max(18, entry.n.item.label.length * 7.4)
        });
      });
    });

    var LABEL_W = 34;
    var LABEL_H = 16;

    function rectOf(pl) {
      var pt = pl.rootSvg.createSVGPoint();
      pt.x = pl.x;
      pt.y = pl.y;
      var ctm = pl.rootSvg.getScreenCTM();
      var sx = pl.x;
      var sy = pl.y;
      if (ctm) {
        var sp = pt.matrixTransform(ctm);
        sx = sp.x;
        sy = sp.y;
      }
      // Si se midió el texto real (unidades SVG locales), usamos su caja.
      if (pl.ub) {
        var s = ctm && ctm.a ? Math.abs(ctm.a) : 1;
        return {
          left: sx + pl.ub.x * s,
          right: sx + (pl.ub.x + pl.ub.w) * s,
          top: sy + pl.ub.y * s,
          bottom: sy + (pl.ub.y + pl.ub.h) * s
        };
      }
      return { left: sx - (pl.w || LABEL_W) / 2, right: sx + (pl.w || LABEL_W) / 2, top: sy - LABEL_H, bottom: sy + 2 };
    }

    function collides(rect) {
      for (var ci = 0; ci < obstacles.length; ci++) {
        var o = obstacles[ci];
        if (rect.left < o.right - 1 && rect.right > o.left + 1 &&
            rect.top < o.bottom - 1 && rect.bottom > o.top + 1) {
          return true;
        }
      }
      return false;
    }

    // Bandas de los pentagramas (5 líneas = path con altura ~0). Sirven
    // para sacar las etiquetas FUERA del pentagrama: por encima de su
    // línea superior. Así nunca quedan sobre las notas ni invaden la
    // zona del pentagrama de fa.
    var staveBands = [];
    try {
      var svgRoot = container.querySelector("svg");
      var ys = [];
      if (svgRoot) {
        for (var ci0 = 0; ci0 < svgRoot.children.length; ci0++) {
          var el0 = svgRoot.children[ci0];
          if (el0.tagName !== "path") {
            continue;
          }
          var r0 = el0.getBoundingClientRect();
          if (r0.height <= 2.5 && r0.width > 150) {
            ys.push(r0.top);
          }
        }
      }
      ys.sort(function (a, b) { return a - b; });
      var group = [];
      for (var yi = 0; yi < ys.length; yi++) {
        if (group.length === 0 || ys[yi] - group[group.length - 1] <= 14) {
          group.push(ys[yi]);
        } else {
          if (group.length >= 4) {
            staveBands.push({ top: group[0], bottom: group[group.length - 1] });
          }
          group = [ys[yi]];
        }
      }
      if (group.length >= 4) {
        staveBands.push({ top: group[0], bottom: group[group.length - 1] });
      }
    } catch (e) { /* sin bandas: no se eleva */ }

    // Dedup: dos voces pueden compartir la misma cabeza (misma nota en
    // dos voces del himno) y generarían dos etiquetas idénticas superpuestas.
    var seenPos = new Map();
    placed = placed.filter(function (pl) {
      var k = pl.rootSvg + "|" + Math.round(pl.x * 2) + "|" + Math.round(pl.y * 2) + "|" + pl.label;
      if (seenPos.has(k)) {
        annotatedCount--;
        return false;
      }
      seenPos.set(k, true);
      return true;
    });

    // Mide la caja real de cada texto (unidades SVG locales) para que el
    // apilado y la detección de solapes sean exactos con cualquier zoom.
    var measureEl = null;
    try {
      if (placed.length) {
        measureEl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        measureEl.setAttribute("class", "note-label");
        measureEl.setAttribute("text-anchor", "middle");
        measureEl.setAttribute("x", "0");
        measureEl.setAttribute("y", "0");
        measureEl.setAttribute("visibility", "hidden");
        placed[0].rootSvg.appendChild(measureEl);
      }
    } catch (e) { measureEl = null; }
    placed.forEach(function (pl) {
      if (!measureEl) {
        return;
      }
      try {
        measureEl.textContent = pl.label;
        var bb = measureEl.getBBox();
        if (bb && bb.width > 0 && bb.height > 0) {
          pl.ub = { x: bb.x, y: bb.y, w: bb.width, h: bb.height };
        }
      } catch (e) { /* sin medida */ }
    });
    if (measureEl && measureEl.parentNode) {
      measureEl.parentNode.removeChild(measureEl);
    }

    // --- Geometría de los pentagramas y de la tinta dibujada ---
    // inkExt[i]: extremo superior e inferior de TODO lo dibujado que
    // pertenece a la banda de pentagrama i (notas, plicas, barras, líneas
    // adicionales, textos musicales…). Las etiquetas se colocan fuera de
    // ese bloque para no pisar nunca una nota.
    staveBands.sort(function (a, b) { return a.top - b.top; });

    // Bloques de 2 pentagramas: en cada par, el primero (arriba) lleva los
    // nombres encima y el segundo (abajo) los lleva debajo, sin depender
    // de la clave (hay pianos con la mano izquierda en clave de sol).
    // Con más pentagramas se repite el patrón 1-A/2-B, 3-A/4-B...
    var bandAbove = [];
    (function () {
      var n = staveBands.length;
      if (!n) {
        return;
      }
      var sizes = [];
      try {
        var pages = (osmd.GraphicSheet && osmd.GraphicSheet.MusicPages) || [];
        for (var pi3 = 0; pi3 < pages.length; pi3++) {
          var systems3 = pages[pi3].MusicSystems || [];
          for (var si5 = 0; si5 < systems3.length; si5++) {
            var sls3 = systems3[si5].StaffLines || [];
            if (sls3.length) {
              sizes.push(sls3.length);
            }
          }
        }
      } catch (e) { sizes = []; }
      var total = 0;
      for (var t = 0; t < sizes.length; t++) {
        total += sizes[t];
      }
      if (total === n) {
        var bi3 = 0;
        for (var s2 = 0; s2 < sizes.length; s2++) {
          for (var o2 = 0; o2 < sizes[s2]; o2++) {
            bandAbove[bi3++] = (o2 % 2) === 0;
          }
        }
        return;
      }
      // Fallback geométrico: separar sistemas por el hueco vertical.
      var bh = Math.max(8, staveBands[0].bottom - staveBands[0].top);
      var gapLimit = bh * 5;
      var order = 0;
      for (var i2 = 0; i2 < n; i2++) {
        if (i2 > 0 && staveBands[i2].top - staveBands[i2 - 1].bottom > gapLimit) {
          order = 0;
        }
        bandAbove[i2] = (order % 2) === 0;
        order++;
      }
    })();
    var inkExt = staveBands.map(function () { return { top: Infinity, bottom: -Infinity }; });
    try {
      var svgRoot2 = container.querySelector("svg");
      if (svgRoot2 && staveBands.length) {
        var bandH = staveBands[0].bottom - staveBands[0].top;
        for (var ci2 = 0; ci2 < svgRoot2.children.length; ci2++) {
          var el2 = svgRoot2.children[ci2];
          if (el2.tagName === "g" && el2.classList && el2.classList.contains("note-label-layer")) {
            continue;
          }
          var rc2 = el2.getBoundingClientRect();
          if (rc2.width <= 0 && rc2.height <= 0) {
            continue;
          }
          var touches = 0;
          var own = -1;
          var ownDist = 1e9;
          for (var bi = 0; bi < staveBands.length; bi++) {
            var bb = staveBands[bi];
            if (rc2.top < bb.bottom && rc2.bottom > bb.top) {
              touches++;
            }
            var dd = rc2.top > bb.bottom ? rc2.top - bb.bottom : (rc2.bottom < bb.top ? bb.top - rc2.bottom : 0);
            if (dd < ownDist) {
              ownDist = dd;
              own = bi;
            }
          }
          // Elementos que abarcan varios pentagramas (barras de sistema,
          // corchetes…) no son tinta de ninguno de ellos.
          if (touches > 1) {
            continue;
          }
          if (own < 0 || ownDist > bandH * 2.2) {
            continue; // demasiado lejos: títulos, cabeceras…
          }
          if (rc2.top < inkExt[own].top) {
            inkExt[own].top = rc2.top;
          }
          if (rc2.bottom > inkExt[own].bottom) {
            inkExt[own].bottom = rc2.bottom;
          }
        }
      }
    } catch (e) { /* sin tinta medible */ }
    for (var ie = 0; ie < inkExt.length; ie++) {
      if (!isFinite(inkExt[ie].top)) {
        inkExt[ie].top = staveBands[ie].top;
      }
      if (!isFinite(inkExt[ie].bottom)) {
        inkExt[ie].bottom = staveBands[ie].bottom;
      }
    }

    function bandIndexForRect(rect) {
      if (!rect) {
        return -1;
      }
      var cy = rect.top + rect.height / 2;
      var best = -1;
      var bestDist = 1e9;
      for (var bi = 0; bi < staveBands.length; bi++) {
        var b = staveBands[bi];
        if (cy >= b.top - 2 && cy <= b.bottom + 2) {
          return bi;
        }
        var d = cy < b.top ? b.top - cy : (cy > b.bottom ? cy - b.bottom : 0);
        if (d < bestDist) {
          bestDist = d;
          best = bi;
        }
      }
      return bestDist < 120 ? best : -1;
    }

    // Límite superior absoluto (debajo de título/subtítulo/compositor).
    function headerBottom() {
      var bottom = container.getBoundingClientRect().top + 12;
      try {
        var allTexts = container.querySelectorAll("svg text");
        for (var ti = 0; ti < allTexts.length; ti++) {
          var tel = allTexts[ti];
          if (tel.closest && tel.closest("g.note-label-layer")) {
            continue;
          }
          var fs = parseFloat(tel.getAttribute("font-size"));
          if (!(fs >= 24)) {
            continue; // solo cabeceras grandes, no números de compás
          }
          var tr = tel.getBoundingClientRect();
          if (tr.bottom > bottom) {
            bottom = tr.bottom;
          }
        }
      } catch (e) { /* sin cabecera */ }
      return bottom;
    }
    var svgBottom = container.getBoundingClientRect().bottom;
    try {
      var svgR = container.querySelector("svg").getBoundingClientRect();
      svgBottom = svgR.bottom;
    } catch (e) { /* usa el contenedor */ }

    // Colocación por FILAS sobre la banda libre de cada pentagrama:
    //  - 1er pentagrama del bloque (arriba): por ENCIMA de su tinta.
    //  - 2º pentagrama del bloque (abajo): por DEBAJO de su tinta.
    // Las filas comparten Y exacta y una separación constante (medida en
    // unidades del pentagrama para que aguante el zoom).
    var obstacles = [];
    var MAX_LANES = 10;
    var GAP = 7;
    function scaleOf(pl) {
      try {
        var ctm = pl.rootSvg.getScreenCTM();
        if (ctm && ctm.a) {
          return Math.abs(ctm.a);
        }
      } catch (e) { /* 1:1 */ }
      return 1;
    }
    placed.sort(function (a, b) {
      return a.x - b.x;
    });
    placed.forEach(function (pl) {
      // Ancla (cabeza de la nota) en coords SVG, para la guía.
      try {
        var hr = pl.anchorRect;
        if (hr) {
          var pa = toSvgCoords(pl.rootSvg, hr.left + hr.width / 2, hr.top + hr.height / 2);
          pl.ax = pa.x;
          pl.ay = pa.y;
        }
      } catch (e) { /* sin guía */ }

      var s = scaleOf(pl);
      var topOff = pl.ub ? pl.ub.y * s : -LABEL_H;
      var botOff = pl.ub ? (pl.ub.y + pl.ub.h) * s : 2;
      var laneStep = Math.max(18 * s, (pl.ub ? pl.ub.h * s : LABEL_H) + 3);

      var bandIdx = bandIndexForRect(pl.anchorRect);
      var above = (bandIdx >= 0 && bandAbove[bandIdx] !== undefined)
        ? bandAbove[bandIdx]
        : pl.above;
      pl.above = above;
      var anchorCx = pl.anchorRect ? (pl.anchorRect.left + pl.anchorRect.width / 2) : 0;
      var bandTop = bandIdx >= 0 ? staveBands[bandIdx].top : (pl.anchorRect ? pl.anchorRect.top : 0);
      var inkTop = bandIdx >= 0 ? inkExt[bandIdx].top : bandTop;
      var inkBottom = bandIdx >= 0 ? inkExt[bandIdx].bottom : bandTop + 40;
      var lane = 0;
      if (above) {
        // Límite superior: tinta del pentagrama de arriba (o cabecera).
        var limit = bandIdx > 0 ? inkExt[bandIdx - 1].bottom + GAP : headerBottom() + GAP;
        var baseY = inkTop - GAP - botOff; // baseline de la fila 0
        for (; lane < MAX_LANES; lane++) {
          var yPx = baseY - lane * laneStep;
          if (yPx + topOff < limit) {
            yPx = limit - topOff;
            pl.y = toSvgCoords(pl.rootSvg, anchorCx, yPx).y;
            break;
          }
          pl.y = toSvgCoords(pl.rootSvg, anchorCx, yPx).y;
          if (!collides(rectOf(pl))) {
            break;
          }
        }
      } else {
        // Límite inferior: tinta del pentagrama de abajo (o fin de página).
        var limitB = bandIdx >= 0 && bandIdx + 1 < staveBands.length
          ? inkExt[bandIdx + 1].top - GAP
          : svgBottom - GAP;
        var baseYB = inkBottom + GAP - topOff; // baseline de la fila 0
        for (; lane < MAX_LANES; lane++) {
          var yPxB = baseYB + lane * laneStep;
          if (yPxB + botOff > limitB) {
            yPxB = limitB - botOff;
            pl.y = toSvgCoords(pl.rootSvg, anchorCx, yPxB).y;
            break;
          }
          pl.y = toSvgCoords(pl.rootSvg, anchorCx, yPxB).y;
          if (!collides(rectOf(pl))) {
            break;
          }
        }
      }
      var done = rectOf(pl);
      obstacles.push({
        left: done.left, right: done.right, top: done.top, bottom: done.bottom,
        owner: pl
      });
    });

    placed.forEach(function (pl) {
      var layer = overlayFor(pl.rootSvg);
      if (showGuides && pl.ax !== undefined) {
        // Guía por tramos: se dibuja de la cabeza a la etiqueta, pero se
        // OCULTA solo la parte que pasa por encima de otro nombre. Así
        // nunca tacha una etiqueta y sigue conectando con su nota.
        var gx2 = pl.x;
        var gy2;
        if (pl.ub) {
          gy2 = pl.above ? pl.y + pl.ub.y + pl.ub.h + 1 : pl.y + pl.ub.y - 1;
        } else {
          gy2 = pl.above ? pl.y + 2 : pl.y - LABEL_H + 2;
        }
        var scrOf = function (x, y) {
          try {
            var p = pl.rootSvg.createSVGPoint();
            p.x = x;
            p.y = y;
            var m = pl.rootSvg.getScreenCTM();
            if (!m) {
              return { x: x, y: y };
            }
            var q = p.matrixTransform(m);
            return { x: q.x, y: q.y };
          } catch (e) {
            return { x: x, y: y };
          }
        };
        var N = 28;
        var blocked = [];
        for (var si3 = 0; si3 <= N; si3++) {
          var t3 = si3 / N;
          var px3 = pl.ax + (gx2 - pl.ax) * t3;
          var py3 = pl.ay + (gy2 - pl.ay) * t3;
          var sc3 = scrOf(px3, py3);
          var hit3 = false;
          for (var gi3 = 0; gi3 < obstacles.length; gi3++) {
            var go3 = obstacles[gi3];
            if (go3.owner === pl) {
              continue;
            }
            if (sc3.x > go3.left - 1 && sc3.x < go3.right + 1 &&
                sc3.y > go3.top - 1 && sc3.y < go3.bottom + 1) {
              hit3 = true;
              break;
            }
          }
          blocked.push(hit3);
        }
        // Une tramos contiguos no bloqueados.
        var drawGuideRun = function (tA, tB) {
          if (!(tB > tA)) {
            return;
          }
          var line2 = document.createElementNS("http://www.w3.org/2000/svg", "line");
          line2.setAttribute("class", "note-guide");
          line2.setAttribute("x1", pl.ax + (gx2 - pl.ax) * tA);
          line2.setAttribute("y1", pl.ay + (gy2 - pl.ay) * tA);
          line2.setAttribute("x2", pl.ax + (gx2 - pl.ax) * tB);
          line2.setAttribute("y2", pl.ay + (gy2 - pl.ay) * tB);
          layer.appendChild(line2);
        };
        var runStart = -1;
        for (var si4 = 0; si4 <= N; si4++) {
          var isFree = !blocked[si4];
          if (isFree && runStart < 0) {
            runStart = si4;
          } else if (!isFree && runStart >= 0) {
            drawGuideRun(runStart / N, (si4 - 1) / N);
            runStart = -1;
          }
        }
        // Cierre del último tramo libre (si la guía acaba en zona libre).
        if (runStart >= 0) {
          drawGuideRun(runStart / N, 1);
        }
      }
      var text = document.createElementNS("http://www.w3.org/2000/svg", "text");
      text.setAttribute("class", "note-label");
      text.setAttribute("x", pl.x);
      text.setAttribute("y", pl.y);
      text.setAttribute("text-anchor", "middle");
      text.textContent = pl.label;
      layer.appendChild(text);
    });

    // Letra: la casilla solo aparece si hay nodos de letra reales.
    // Se aplica visibilidad (no se borra) para que reaparezca al marcar.
    lyricsLabel.hidden = lyricsNodes.length === 0;
    if (lyricsNodes.length === 0) {
      lyricsCheck.checked = true;
    }
    for (var lni = 0; lni < lyricsNodes.length; lni++) {
      try {
        lyricsNodes[lni].style.display = showLyrics ? "" : "none";
      } catch (e) { /* nodo no ocultable */ }
    }

    if (annotatedCount > 0) {
      var parts = [];
      if (trebleCount > 0) {
        parts.push(trebleCount + " en clave de sol");
      }
      if (bassCount > 0) {
        parts.push(bassCount + " en clave de fa");
      }
      var msg = "Anotadas " + annotatedCount + " notas (" + parts.join(" y ") + ").";
      if (skippedCount > 0) {
        msg += " " + skippedCount + " en otras claves se muestran sin anotar.";
      } else {
        msg += " ¡A practicar sin contar desde el Do!";
      }
      showInfo(msg);
    } else if (skippedCount > 0) {
      showInfo("No hay notas en clave de sol ni de fa que anotar en esta partitura.", true);
    }
    printBtn.disabled = false;
    svgBtn.disabled = false;
  }

  // Ajusta el zoom para que la partitura quepa en el contenedor (solo reduce).
  function fitWidth() {
    var svg = container.querySelector("svg");
    if (!svg) {
      return;
    }
    var avail = container.clientWidth - 32;
    var w = svg.getBoundingClientRect().width;
    if (w > avail && w > 0) {
      currentZoom = Math.max(0.4, currentZoom * (avail / w));
      osmd.Zoom = currentZoom;
      osmd.render();
    }
  }

  // Quita pentagramas vacíos de un MusicXML: algunas partituras declaran
  // varios pentagramas (p. ej. 6) pero solo usan unos pocos; el resto son
  // pentagramas en blanco que descolocan la lectura y las anotaciones.
  // Detectamos los pentagramas con alguna nota con altura y rehacemos el
  // XML con esos pentagramas renumerados 1..K (sin <backup> huérfanos).
  function trimEmptyStaves(xmlText) {
    try {
      var doc = new DOMParser().parseFromString(xmlText, "application/xml");
      if (!doc || doc.getElementsByTagName("parsererror").length) {
        return xmlText;
      }
      var parts = Array.prototype.slice.call(doc.getElementsByTagName("part"));
      var changed = false;

      parts.forEach(function (part) {
        var maxStaves = 1;
        Array.prototype.slice.call(part.getElementsByTagName("staves")).forEach(function (st) {
          var n = parseInt((st.textContent || "").trim(), 10);
          if (n > maxStaves) {
            maxStaves = n;
          }
        });
        if (maxStaves <= 1) {
          return;
        }

        var used = {};
        Array.prototype.slice.call(part.getElementsByTagName("note")).forEach(function (note) {
          var hasSound = false;
          for (var ci = 0; ci < note.children.length; ci++) {
            var ntag = note.children[ci].tagName;
            if (ntag === "pitch" || ntag === "unpitched") {
              hasSound = true;
              break;
            }
          }
          if (!hasSound) {
            return;
          }
          var num = 1;
          for (var cj = 0; cj < note.children.length; cj++) {
            if (note.children[cj].tagName === "staff") {
              num = parseInt(note.children[cj].textContent, 10) || 1;
              break;
            }
          }
          if (num >= 1 && num <= maxStaves) {
            used[num] = true;
          }
        });
        var usedNums = Object.keys(used).map(Number).sort(function (a, b) { return a - b; });
        if (usedNums.length === 0 || usedNums.length === maxStaves) {
          return;
        }
        var map = {};
        usedNums.forEach(function (n, idx) { map[n] = idx + 1; });
        var keptCount = usedNums.length;
        changed = true;

        function childByTag(el, tag) {
          for (var i = 0; i < el.children.length; i++) {
            if (el.children[i].tagName === tag) {
              return el.children[i];
            }
          }
          return null;
        }
        function staffNumberOf(el) {
          var st = childByTag(el, "staff");
          if (!st) {
            return 1;
          }
          var n = parseInt(st.textContent, 10);
          return isNaN(n) ? 1 : n;
        }

        // <attributes>: actualizar <staves> y renumerar/borrar clefs.
        Array.prototype.slice.call(part.getElementsByTagName("attributes")).forEach(function (attr) {
          Array.prototype.slice.call(attr.children).forEach(function (child) {
            var tag = child.tagName;
            if (tag === "staves") {
              child.textContent = String(keptCount);
            } else if (tag === "clef" || tag === "staff-details") {
              var attrNum = child.getAttribute("number");
              var num = attrNum ? (parseInt(attrNum, 10) || 1) : 1;
              if (map[num] === undefined) {
                attr.removeChild(child);
              } else {
                child.setAttribute("number", String(map[num]));
              }
            }
          });
        });

        // <print><staff-layout number="N">: quitar los pentagramas no usados.
        Array.prototype.slice.call(part.getElementsByTagName("staff-layout")).forEach(function (layout) {
          var attrNum = layout.getAttribute("number");
          var num = attrNum ? (parseInt(attrNum, 10) || 1) : 1;
          if (map[num] === undefined) {
            if (layout.parentNode) {
              layout.parentNode.removeChild(layout);
            }
          } else {
            layout.setAttribute("number", String(map[num]));
          }
        });

        // Rehacer cada compás: los pentagramas van en bloques separados por
        // <backup>; quitamos los bloques de pentagramas no usados y
        // conservamos/renumeramos el resto.
        Array.prototype.slice.call(part.getElementsByTagName("measure")).forEach(function (measure) {
          var kids = Array.prototype.slice.call(measure.children);
          var segments = [];
          var cur = { nodes: [], backup: null };
          kids.forEach(function (ch) {
            if (ch.tagName === "backup") {
              segments.push(cur);
              cur = { nodes: [], backup: ch };
            } else {
              cur.nodes.push(ch);
            }
          });
          segments.push(cur);

          var needsRebuild = false;
          segments.forEach(function (seg) {
            seg.nodes.forEach(function (node) {
              if (node.tagName === "note" && map[staffNumberOf(node)] === undefined) {
                needsRebuild = true;
              }
              if (node.tagName === "direction") {
                var dstaff = childByTag(node, "staff");
                if (dstaff && map[parseInt(dstaff.textContent, 10)] === undefined) {
                  needsRebuild = true;
                }
              }
            });
          });

          if (!needsRebuild) {
            segments.forEach(function (seg) {
              seg.nodes.forEach(function (node) {
                if (node.tagName === "note" || node.tagName === "direction" ||
                    node.tagName === "harmony" || node.tagName === "figured-bass") {
                  var st = childByTag(node, "staff");
                  if (st) {
                    var n = parseInt(st.textContent, 10);
                    if (map[n] !== undefined) {
                      st.textContent = String(map[n]);
                    }
                  }
                }
              });
            });
            return;
          }

          var out = [];
          var musicEmitted = false;
          var prevMusicDuration = 0;

          function durationOfSeg(seg) {
            for (var di = 0; di < seg.nodes.length; di++) {
              var node = seg.nodes[di];
              if (node.tagName === "note") {
                var d = childByTag(node, "duration");
                if (d) {
                  return parseInt(d.textContent, 10) || 0;
                }
              }
            }
            return 0;
          }

          segments.forEach(function (seg) {
            var kept = [];
            var hasMusic = false;
            seg.nodes.forEach(function (node) {
              var tag = node.tagName;
              if (tag === "note") {
                var num = staffNumberOf(node);
                if (map[num] === undefined) {
                  return;
                }
                var stEl = childByTag(node, "staff");
                if (stEl) {
                  stEl.textContent = String(map[num]);
                }
                kept.push(node);
                hasMusic = true;
              } else if (tag === "direction" || tag === "harmony" || tag === "figured-bass") {
                var stEl2 = childByTag(node, "staff");
                if (stEl2) {
                  var n2 = parseInt(stEl2.textContent, 10) || 1;
                  if (map[n2] === undefined) {
                    return;
                  }
                  stEl2.textContent = String(map[n2]);
                }
                kept.push(node);
              } else {
                kept.push(node);
              }
            });

            if (hasMusic) {
              if (musicEmitted) {
                if (seg.backup) {
                  out.push(seg.backup);
                } else if (prevMusicDuration > 0) {
                  var bk = doc.createElement("backup");
                  var dur = doc.createElement("duration");
                  dur.textContent = String(prevMusicDuration);
                  bk.appendChild(dur);
                  out.push(bk);
                }
              }
              Array.prototype.push.apply(out, kept);
              prevMusicDuration = durationOfSeg(seg);
              musicEmitted = true;
            } else {
              Array.prototype.push.apply(out, kept);
            }
          });

          while (measure.firstChild) {
            measure.removeChild(measure.firstChild);
          }
          out.forEach(function (node) {
            measure.appendChild(node);
          });
        });
      });

      if (!changed) {
        return xmlText;
      }
      var serialized = new XMLSerializer().serializeToString(doc);
      if (!/^\s*<\?xml/i.test(serialized)) {
        serialized = '<?xml version="1.0" encoding="UTF-8"?>\n' + serialized;
      }
      return serialized;
    } catch (e) {
      return xmlText;
    }
  }

  // Elige el MusicXML real dentro de un .mxl: primero META-INF/container.xml
  // (estándar), con reintentos si el contenedor falta o apunta mal.
  function pickScoreXml(zip) {
    function candidates() {
      var names = Object.keys(zip.files).filter(function (n) {
        var f = zip.files[n];
        return !f.dir && /\.xml$/i.test(n) &&
          !/^__MACOSX/.test(n) &&
          n.toLowerCase() !== "meta-inf/container.xml";
      });
      var scored = names.map(function (n) {
        var score = 0;
        if (/(^|\/)score[^/]*\.xml$/i.test(n)) {
          score += 3;
        }
        if (/musescore/i.test(n)) {
          score += 1;
        }
        if (/^meta-inf\//i.test(n)) {
          score -= 5;
        }
        if ((n.match(/\//g) || []).length > 1) {
          score -= 1;
        }
        return { name: n, score: score };
      });
      scored.sort(function (a, b) {
        return b.score - a.score;
      });
      return scored.map(function (s) {
        return s.name;
      });
    }
    var containerFile = zip.file("META-INF/container.xml");
    if (!containerFile) {
      var lower = Object.keys(zip.files).filter(function (n) {
        return n.toLowerCase() === "meta-inf/container.xml";
      });
      containerFile = lower.length ? zip.file(lower[0]) : null;
    }
    if (!containerFile) {
      var cands = candidates();
      if (cands.length === 0) {
        return Promise.reject(new Error("El .mxl no contiene ningún MusicXML."));
      }
      return Promise.resolve(cands[0]);
    }
    return containerFile.async("string").then(function (xmlText) {
      var m = xmlText.match(/full-path\s*=\s*["']([^"']+)["']/i);
      if (m && zip.file(m[1])) {
        return m[1];
      }
      var cands = candidates();
      if (cands.length === 0) {
        throw new Error("El .mxl no contiene ningún MusicXML.");
      }
      return cands[0];
    });
  }

  function loadScore(data, filename, fallbackTitle, titleOverride) {
    clearInfo();
    showInfo("Cargando " + filename + "…");
    if (!osmd) {
      osmd = new window.opensheetmusicdisplay.OpenSheetMusicDisplay(container, {
        autoResize: false,
        backend: "svg",
        drawTitle: true,
        drawSubtitle: true,
        // El compositor/autor no aporta nada aquí y ocupa sitio en la
        // cabecera: el nombre ya está en el selector de biblioteca.
        drawComposer: false
      });
      // Reserva espacio para la banda de nombres encima de cada pentagrama:
      // más separación entre sistemas y más margen superior.
      try {
        var rules = osmd.EngravingRules;
        rules.MinSkyBottomDistBetweenSystems += 15;
        rules.PageTopMargin += 12;
      } catch (e) { /* reglas no disponibles */ }
    }
    // Restaurar opciones de cabecera en cada carga (una carga anterior
    // pudo haberlas desactivado).
    try {
      osmd.DrawTitle = true;
      osmd.DrawSubtitle = true;
      osmd.DrawComposer = false;
    } catch (e) { /* opciones no disponibles */ }
    var titleFallback = (fallbackTitle !== undefined && fallbackTitle !== null)
      ? String(fallbackTitle)
      : "";
    var isMxl = /\.mxl$/i.test(filename);
    var loadPromise;
    if (isMxl) {
      loadPromise = JSZip.loadAsync(data).then(function (zip) {
        return pickScoreXml(zip).then(function (entry) {
          return zip.file(entry).async("string");
        });
      }).then(function (xmlText) {
        return osmd.load(trimEmptyStaves(xmlText), titleFallback);
      });
    } else {
      var text = (typeof data === "string") ? data : new TextDecoder().decode(data);
      loadPromise = osmd.load(trimEmptyStaves(text), titleFallback);
    }
    loadPromise.then(function () {
      try {
        if (osmd.Sheet) {
          // En la biblioteca manda el título curado de library.json (los
          // XML a veces traen títulos/autores que no corresponden).
          if (titleOverride && (osmd.Sheet.TitleString || "") !== titleOverride) {
            osmd.Sheet.TitleString = String(titleOverride);
            if (typeof osmd.updateGraphic === "function") {
              osmd.updateGraphic();
            }
          }
          // Si no hay título alguno, no debe quedar "Untitled Score" ni
          // un hueco reservado para título.
          if (!(osmd.Sheet.TitleString || "").trim()) {
            osmd.DrawTitle = false;
            osmd.DrawSubtitle = false;
            if (typeof osmd.updateGraphic === "function") {
              osmd.updateGraphic();
            }
          }
        }
      } catch (e) { /* sin título que ajustar */ }
      currentZoom = 1;
      osmd.Zoom = currentZoom;
      osmd.render();
      fitWidth();
      annotate();
    }).catch(function (err) {
      console.error(err);
      showInfo("No se pudo cargar la partitura: " + (err && err.message ? err.message : err), true);
    });
  }

  fileInput.addEventListener("change", function () {
    var file = fileInput.files && fileInput.files[0];
    if (!file) {
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      loadScore(reader.result, file.name);
    };
    if (/\.mxl$/i.test(file.name)) {
      reader.readAsArrayBuffer(file);
    } else {
      reader.readAsText(file);
    }
  });

  // Biblioteca preguardada: lee scores/library.json y ofrece el selector.
  // Para añadir una partitura: copia el .mxl/.musicxml a scores/ y añade
  // una entrada {file, title, composer, level} en library.json.
  function loadLibrary() {
    fetch("scores/library.json").then(function (r) {
      if (!r.ok) {
        throw new Error("No se encontró scores/library.json.");
      }
      return r.json();
    }).then(function (lib) {
      (lib.scores || []).forEach(function (entry, idx) {
        var opt = document.createElement("option");
        opt.value = String(idx);
        opt.textContent = entry.title +
          (entry.composer ? " — " + entry.composer : "") +
          (entry.level ? " (" + entry.level + ")" : "");
        librarySelect.appendChild(opt);
      });
      librarySelect.dataset.library = JSON.stringify(lib.scores || []);
    }).catch(function (err) {
      console.error(err);
      var opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "(biblioteca no disponible)";
      librarySelect.appendChild(opt);
    });
  }

  librarySelect.addEventListener("change", function () {
    var idx = librarySelect.value;
    if (idx === "") {
      return;
    }
    var lib = [];
    try {
      lib = JSON.parse(librarySelect.dataset.library || "[]");
    } catch (e) {
      lib = [];
    }
    var entry = lib[Number(idx)];
    if (!entry || !entry.file) {
      return;
    }
    var path = entry.file.indexOf("../") === 0 ? entry.file.slice(3) : "scores/" + entry.file;
    fetch(path).then(function (r) {
      if (!r.ok) {
        throw new Error("No se encontró " + path + ".");
      }
      var isMxl = /\.mxl$/i.test(entry.file);
      return (isMxl ? r.arrayBuffer() : r.text()).then(function (data) {
        return { data: data, name: entry.file.split("/").pop(), title: entry.title };
      });
    }).then(function (loaded) {
      loadScore(loaded.data, loaded.name, loaded.title, loaded.title);
    }).catch(function (err) {
      showInfo("No se pudo cargar de la biblioteca: " + err.message, true);
    });
  });

  langSelect.addEventListener("change", annotate);
  octaveCheck.addEventListener("change", annotate);
  guideCheck.addEventListener("change", annotate);
  lyricsCheck.addEventListener("change", annotate);

  loadLibrary();

  zoomInBtn.addEventListener("click", function () {
    if (!osmd || !osmd.Sheet) {
      return;
    }
    currentZoom = Math.min(3, currentZoom + 0.2);
    osmd.Zoom = currentZoom;
    renderAndAnnotate();
  });

  zoomOutBtn.addEventListener("click", function () {
    if (!osmd || !osmd.Sheet) {
      return;
    }
    currentZoom = Math.max(0.4, currentZoom - 0.2);
    osmd.Zoom = currentZoom;
    renderAndAnnotate();
  });

  var resizeTimer = null;
  window.addEventListener("resize", function () {
    if (!osmd || !osmd.Sheet) {
      return;
    }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderAndAnnotate, 300);
  });

  printBtn.addEventListener("click", function () {
    window.print();
  });

  svgBtn.addEventListener("click", function () {
    var svg = container.querySelector("svg");
    if (!svg) {
      return;
    }
    var clone = svg.cloneNode(true);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    var blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "partitura-anotada.svg";
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
    }, 5000);
  });
})();
