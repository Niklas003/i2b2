i2b2.CohortTimeline = {};

// ---------------------------------------------------------------------------------------
// configuration (deployment specific, see config.json)
const CFG_MIN_VALUES = {
    maxCohorts: 1,
    maxConcepts: 1,
    maxBuckets: 1,
    maxQueries: 1,
    concurrency: 1,
    pollIntervalMs: 1,
    maxPollAttempts: 1,
    // planned query count from which the user is warned that the run may take a while
    longRunHintQueries: 1,
    // 0 disables masking; otherwise counts in [1, smallCounts) are shown as "<smallCounts"
    smallCounts: 0
};

i2b2.CohortTimeline.loadConfig = function() {
    return fetch("config.json", {cache: "no-store"}).then((resp) => {
        if (!resp.ok) throw new Error(`config.json konnte nicht geladen werden (HTTP ${resp.status})`);
        return resp.json();
    }).then((cfg) => {
        const invalid = Object.keys(CFG_MIN_VALUES).filter((k) => !Number.isInteger(cfg[k]) || cfg[k] < CFG_MIN_VALUES[k]);
        if (invalid.length > 0) throw new Error("Ungültige oder fehlende Werte in config.json: " + invalid.join(", "));
        if (cfg.maxConcepts > CONCEPT_COLORS.length) throw new Error(`maxConcepts darf höchstens ${CONCEPT_COLORS.length} sein`);
        return cfg;
    });
};

const configPromise = i2b2.CohortTimeline.loadConfig();

// stable technical identifier, used to tell plugin queries apart in the usage statistics
const QUERY_NAME_PREFIX = "plugin_cohort_coverage_explorer";

const TERMINAL_SUCCESS_STATES = ["FINISHED", "COMPLETED"];
const TERMINAL_FAILURE_STATES = ["ERROR", "INCOMPLETE", "TIMEOUT"];

const MEASURES = {
    count: {label: "Anzahl Patienten", unit: "", digits: 0, value: (count) => count},
    percent: {label: "% der Kohorte", unit: " %", digits: 2, value: (count, size) => size > 0 ? 100 * count / size : null},
    permille: {label: "je 1.000 Kohortenpatienten", unit: " ‰", digits: 2, value: (count, size) => size > 0 ? 1000 * count / size : null}
};

const COMBINE_LABELS = {or: " ODER ", and: " UND "};
const COMBINE_MODE_LABELS = {separate: "getrennt ausgewertet", or: "kombiniert (ODER)", and: "kombiniert (UND)"};
const GRANULARITY_LABELS = {year: "Jahr", quarter: "Quartal", month: "Monat"};

// fixed order, one color per concept position; validated for color vision deficiency
// (dataviz reference palette), so maxConcepts must not exceed its length
const CONCEPT_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"];

const CHART_GROUP = "cohortCoverage";

const STEPS = ["selection", "visualization", "report"];

// legend entries are cut off at this pixel width, the full name is shown on hover
const LEGEND_ITEM_WIDTH = 220;
const TOOLTIP_MAX_WIDTH = 400;

// px; scaled to the page width when printed
const REPORT_CHART_SIZE = {width: 1000, height: 460};

i2b2.CohortTimeline.getConceptColor = function(index) {
    return CONCEPT_COLORS[index];
};

// ---------------------------------------------------------------------------------------
// small helpers (no i2b2.h.* available inside the plugin sandbox)
function escapeXml(str) {
    if (str === undefined || str === null) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function pad2(n) {
    return String(n).padStart(2, "0");
}

function daysInMonth(year, month) {
    // month is 1-based; day 0 of the following month is the last day of this month
    return new Date(year, month, 0).getDate();
}

function parseXmlString(str) {
    const doc = new DOMParser().parseFromString(str, "text/xml");
    if (doc.querySelector("parsererror")) {
        throw new Error("Antwort konnte nicht als XML gelesen werden");
    }
    return doc;
}

function firstTagText(node, tagName) {
    const el = node.getElementsByTagName(tagName)[0];
    return el && el.firstChild ? el.firstChild.nodeValue : undefined;
}

// direct child only: nested elements (e.g. query_result_type) reuse tag names like "description"
function childText(node, tagName) {
    const el = Array.from(node.children).find((c) => c.tagName === tagName);
    return el && el.firstChild ? el.firstChild.nodeValue : undefined;
}

function formatNumber(value, maxFractionDigits = 0) {
    return value.toLocaleString("de-DE", {maximumFractionDigits: maxFractionDigits});
}

function formatDuration(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    if (seconds < 60) return `${seconds} s`;
    return `${Math.floor(seconds / 60)} min ${pad2(seconds % 60)} s`;
}

// long concept names are cut off by CSS (.truncate), the full text stays in the tooltip
function truncatedHtml(text) {
    const escaped = escapeXml(text);
    return `<span class="truncate" title="${escaped}">${escaped}</span>`;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function downloadHref(href, filename) {
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    downloadHref(url, filename);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// i2b2 names generated patient sets 'Patient Set for "<query name>"'
function cohortDisplayName(description) {
    const match = /^Patient Set for "(.*)"$/s.exec(description);
    return match ? match[1] : description;
}

class CancelledError extends Error {}

// ---------------------------------------------------------------------------------------
// bucket generation
i2b2.CohortTimeline.generateBuckets = function(granularity, startYear, endYear) {
    let sy = startYear;
    let ey = endYear;
    if (sy > ey) { const t = sy; sy = ey; ey = t; }

    const buckets = [];
    for (let year = sy; year <= ey; year++) {
        if (granularity === "year") {
            buckets.push({
                label: String(year),
                dateFrom: `${year}-01-01T00:00:00`,
                dateTo: `${year}-12-31T23:59:59`
            });
        } else if (granularity === "quarter") {
            for (let q = 1; q <= 4; q++) {
                const startMonth = (q - 1) * 3 + 1;
                const endMonth = startMonth + 2;
                const lastDay = daysInMonth(year, endMonth);
                buckets.push({
                    label: `${year} Q${q}`,
                    dateFrom: `${year}-${pad2(startMonth)}-01T00:00:00`,
                    dateTo: `${year}-${pad2(endMonth)}-${pad2(lastDay)}T23:59:59`
                });
            }
        } else { // month
            for (let m = 1; m <= 12; m++) {
                const lastDay = daysInMonth(year, m);
                buckets.push({
                    label: `${year}-${pad2(m)}`,
                    dateFrom: `${year}-${pad2(m)}-01T00:00:00`,
                    dateTo: `${year}-${pad2(m)}-${pad2(lastDay)}T23:59:59`
                });
            }
        }
    }
    return buckets;
};

// ---------------------------------------------------------------------------------------
// series: one series = one cohort combined with one or more concepts
i2b2.CohortTimeline.buildSeries = function(cohorts, concepts, combineMode) {
    if (combineMode === "separate") {
        return cohorts.flatMap((cohort) => concepts.map((concept, idx) => ({
            id: `${cohort.id}|${concept.key}`,
            label: `${cohort.name} · ${concept.name}`,
            conceptLabel: concept.name,
            colorIndex: idx,
            cohort: cohort,
            concepts: [concept],
            op: "or"
        })));
    }
    const conceptLabel = concepts.map((c) => c.name).join(COMBINE_LABELS[combineMode]);
    return cohorts.map((cohort) => ({
        id: cohort.id,
        label: `${cohort.name} · ${conceptLabel}`,
        conceptLabel: conceptLabel,
        colorIndex: 0,
        cohort: cohort,
        concepts: concepts,
        op: combineMode
    }));
};

// ---------------------------------------------------------------------------------------
// query XML building
i2b2.CohortTimeline.buildResultOutputXml = function() {
    // "patient_encounter_set" is not a registered result type on every i2b2 deployment;
    // requesting an unregistered type rejects the whole query submission (not just that
    // metric), so only the universally-available patient count is requested here.
    return "<result_output_list>" +
        '<result_output priority_index="1" name="patient_count_xml"/>' +
        "</result_output_list>";
};

i2b2.CohortTimeline.buildItemXml = function({key, name, tooltip, hlevel, isSynonym, itemClass}) {
    return "<item>" +
        `<hlevel>${hlevel}</hlevel>` +
        `<item_name>${escapeXml(name)}</item_name>` +
        `<item_key>${escapeXml(key)}</item_key>` +
        `<tooltip>${escapeXml(tooltip)}</tooltip>` +
        (itemClass ? `<class>${itemClass}</class>` : "") +
        `<item_is_synonym>${isSynonym}</item_is_synonym>` +
    "</item>";
};

i2b2.CohortTimeline.buildCohortItemXml = function(cohort) {
    return i2b2.CohortTimeline.buildItemXml({
        key: "patient_set_coll_id:" + cohort.id,
        name: cohort.name,
        tooltip: cohort.name,
        hlevel: 0,
        isSynonym: "false"
    });
};

i2b2.CohortTimeline.buildConceptItemXml = function(concept) {
    return i2b2.CohortTimeline.buildItemXml({
        key: concept.key,
        name: concept.name,
        tooltip: concept.tooltip || concept.name,
        hlevel: concept.level !== undefined && concept.level !== null ? concept.level : 0,
        isSynonym: (concept.synonym_cd === true || concept.synonym_cd === "Y") ? "true" : "false",
        itemClass: "ENC"
    });
};

i2b2.CohortTimeline.buildPanelXml = function(panelNumber, itemsXml, bucket) {
    return "<panel>" +
        `<panel_number>${panelNumber}</panel_number>` +
        "<panel_accuracy_scale>100</panel_accuracy_scale>" +
        "<invert>0</invert>" +
        (bucket ? `<panel_date_from>${bucket.dateFrom}</panel_date_from><panel_date_to>${bucket.dateTo}</panel_date_to>` : "") +
        "<panel_timing>ANY</panel_timing>" +
        "<total_item_occurrences>1</total_item_occurrences>" +
        itemsXml +
    "</panel>";
};

// panel 1 restricts to the cohort, the concept panels carry the time window; i2b2 ANDs
// panels and ORs items within a panel, so "or" = one panel, "and" = one panel per concept
i2b2.CohortTimeline.buildQueryDefinitionXml = function(cohort, concepts, op, bucket, queryName) {
    const panels = [i2b2.CohortTimeline.buildPanelXml(1, i2b2.CohortTimeline.buildCohortItemXml(cohort))];
    if (op === "and") {
        concepts.forEach((c, idx) => {
            panels.push(i2b2.CohortTimeline.buildPanelXml(idx + 2, i2b2.CohortTimeline.buildConceptItemXml(c), bucket));
        });
    } else if (concepts.length > 0) {
        panels.push(i2b2.CohortTimeline.buildPanelXml(2, concepts.map(i2b2.CohortTimeline.buildConceptItemXml).join(""), bucket));
    }

    return "<query_definition>" +
        `<query_name>${escapeXml(queryName)}</query_name>` +
        "<query_timing>ANY</query_timing>" +
        "<specificity_scale>0</specificity_scale>" +
        panels.join("") +
        "</query_definition>";
};

// ---------------------------------------------------------------------------------------
// query execution
// each query creates its own query_master, which would otherwise flood the user's
// query history ("Abfragen") with one throwaway entry per data point
i2b2.CohortTimeline.deleteQueryMasterQuiet = function(qmId) {
    if (!qmId) return;
    i2b2.ajax.CRC.deleteQueryMaster({qm_key_value: qmId}).catch((e) => {
        console.warn("CohortTimeline: konnte Query nicht aus der Historie entfernen (qm_key_value=" + qmId + ")", e);
    });
};

// a running CRC query can't be cancelled from the client; a stopped job only stops waiting for it
i2b2.CohortTimeline.pollPatientCount = async function(qiId, job) {
    const cfg = i2b2.CohortTimeline.cfg;
    for (let attempt = 0; attempt < cfg.maxPollAttempts; attempt++) {
        if (job && job.stopped) throw new CancelledError();
        const xmlStr = await i2b2.ajax.CRC.getQueryResultInstanceList_fromQueryInstanceId({qi_key_value: qiId});
        const instances = parseXmlString(xmlStr).getElementsByTagName("query_result_instance");
        for (let i = 0; i < instances.length; i++) {
            const inst = instances[i];
            const typeEl = inst.getElementsByTagName("query_result_type")[0];
            const statusEl = inst.getElementsByTagName("query_status_type")[0];
            if (!typeEl || !statusEl || firstTagText(typeEl, "name") !== "PATIENT_COUNT_XML") continue;

            const status = firstTagText(statusEl, "name");
            if (TERMINAL_FAILURE_STATES.includes(status)) throw new Error("Abfrage endete mit Status " + status);
            if (TERMINAL_SUCCESS_STATES.includes(status)) {
                const count = parseInt(firstTagText(inst, "set_size"), 10);
                if (!Number.isFinite(count)) throw new Error("Keine gültige Patientenanzahl in der Antwort");
                return count;
            }
        }
        await sleep(cfg.pollIntervalMs);
    }
    throw new Error("Zeitüberschreitung beim Warten auf das Abfrageergebnis");
};

i2b2.CohortTimeline.runPatientCountQuery = async function(cohort, concepts, op, bucket, job) {
    const bucketPart = bucket ? bucket.label.replace(/\s+/g, "") : "cohortsize";
    const queryName = `${QUERY_NAME_PREFIX}_${bucketPart}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const xmlStr = await i2b2.ajax.CRC.runQueryInstance_fromQueryDefinition({
        psm_query_definition: i2b2.CohortTimeline.buildQueryDefinitionXml(cohort, concepts, op, bucket, queryName),
        psm_result_output: i2b2.CohortTimeline.buildResultOutputXml(),
        result_wait_time: 5
    });
    const doc = parseXmlString(xmlStr);
    const qiId = firstTagText(doc, "query_instance_id");
    const qmId = firstTagText(doc, "query_master_id");
    if (!qiId) throw new Error("Keine query_instance_id in der Antwort gefunden");
    try {
        return await i2b2.CohortTimeline.pollPatientCount(qiId, job);
    } finally {
        i2b2.CohortTimeline.deleteQueryMasterQuiet(qmId);
    }
};

// the exact value of a masked count is never stored, so it can't leak via state, table or export
i2b2.CohortTimeline.toCell = function(count) {
    const threshold = i2b2.CohortTimeline.cfg.smallCounts;
    if (threshold > 0 && count > 0 && count < threshold) return {status: "masked", count: null};
    return {status: "ok", count: count};
};

// the first failure stops the job, so the other workers don't pick up new items
i2b2.CohortTimeline.runPool = function(items, concurrency, job, worker) {
    let cursor = 0;
    const workers = Array.from({length: Math.min(concurrency, items.length)}, async () => {
        while (cursor < items.length && !job.stopped) {
            const item = items[cursor++];
            try {
                await worker(item);
            } catch (e) {
                job.stopped = true;
                throw e;
            }
        }
    });
    return Promise.all(workers);
};

i2b2.CohortTimeline.plannedQueryCount = function() {
    const model = i2b2.model;
    const buckets = i2b2.CohortTimeline.generateBuckets(model.granularity, model.startYear, model.endYear);
    const series = i2b2.CohortTimeline.buildSeries(model.cohorts, model.concepts, model.combineMode);
    return {buckets, series, total: buckets.length * series.length};
};

i2b2.CohortTimeline.validatePlan = function(plan) {
    const cfg = i2b2.CohortTimeline.cfg;
    if (plan.buckets.length > cfg.maxBuckets) {
        return `Zu viele Zeitfenster (${plan.buckets.length}) - bitte Zeitraum eingrenzen (maximal ${cfg.maxBuckets}).`;
    }
    if (plan.total > cfg.maxQueries) {
        return `Zu viele Abfragen (${plan.buckets.length} Zeitfenster × ${plan.series.length} Reihen = ${plan.total}) ` +
            `- bitte Zeitraum, Kohorten oder Konzepte reduzieren (maximal ${cfg.maxQueries}).`;
    }
    return null;
};

// ---------------------------------------------------------------------------------------
// run lifecycle: results are only kept (and shown) once every query of the run succeeded
i2b2.CohortTimeline.job = null;

i2b2.CohortTimeline.runAll = function() {
    if (i2b2.CohortTimeline.job) return;
    const model = i2b2.model;
    const plan = i2b2.CohortTimeline.plannedQueryCount();
    const error = i2b2.CohortTimeline.validatePlan(plan);
    if (error) {
        i2b2.CohortTimeline.renderStatus(error, "status-error");
        return;
    }

    const tasks = plan.series.flatMap((s) => plan.buckets.map((b) => ({series: s, bucket: b})));
    const job = {total: tasks.length, completed: 0, startedAt: Date.now(), stopped: false, cancelled: false, cells: {}};
    plan.series.forEach((s) => { job.cells[s.id] = {}; });
    job.timer = setInterval(() => i2b2.CohortTimeline.renderProgress(job), 1000);
    i2b2.CohortTimeline.job = job;
    model.run = null;
    model.zoom = null;
    i2b2.CohortTimeline.saveState();
    i2b2.CohortTimeline.renderStatus("", "");
    i2b2.CohortTimeline.renderAll();

    i2b2.CohortTimeline.runPool(tasks, i2b2.CohortTimeline.cfg.concurrency, job, async ({series, bucket}) => {
        const count = await i2b2.CohortTimeline.runPatientCountQuery(series.cohort, series.concepts, series.op, bucket, job);
        job.cells[series.id][bucket.label] = i2b2.CohortTimeline.toCell(count);
        job.completed++;
        i2b2.CohortTimeline.renderProgress(job);
    }).then(() => {
        if (job.cancelled) return;
        i2b2.CohortTimeline.finishJob(job);
        model.run = {
            buckets: plan.buckets,
            series: plan.series,
            cells: job.cells,
            definition: {granularity: model.granularity, combineMode: model.combineMode}
        };
        model.zoom = {start: 0, end: plan.buckets.length - 1};
        model.step = "visualization";
        i2b2.CohortTimeline.saveState();
        i2b2.CohortTimeline.renderAll();
    }).catch((e) => {
        if (job.cancelled) return;
        i2b2.CohortTimeline.finishJob(job);
        console.error("CohortTimeline: Berechnung fehlgeschlagen", e);
        i2b2.CohortTimeline.renderStatus(`Berechnung fehlgeschlagen (${e.message}). Es werden keine Teilergebnisse angezeigt.`, "status-error");
        i2b2.CohortTimeline.renderAll();
    });
};

i2b2.CohortTimeline.finishJob = function(job) {
    clearInterval(job.timer);
    if (i2b2.CohortTimeline.job === job) i2b2.CohortTimeline.job = null;
};

i2b2.CohortTimeline.cancelRun = function() {
    const job = i2b2.CohortTimeline.job;
    if (!job) return;
    job.stopped = true;
    job.cancelled = true;
    i2b2.CohortTimeline.finishJob(job);
    i2b2.CohortTimeline.renderStatus("Berechnung abgebrochen. Bereits gestartete Abfragen laufen auf dem Server noch zu Ende, ihre Ergebnisse werden verworfen.", "status-idle");
    i2b2.CohortTimeline.renderAll();
};

// ---------------------------------------------------------------------------------------
// cohort size: a cohort-only count query, so the base for relative values is computed
// exactly like the counts themselves
i2b2.CohortTimeline.fetchCohortSize = function(cohortId) {
    const cohort = i2b2.model.cohorts.find((c) => c.id === cohortId);
    cohort.sizeStatus = "pending";
    i2b2.CohortTimeline.runPatientCountQuery(cohort, [], "or", null).then((size) => {
        return {size: size, sizeStatus: "ok"};
    }).catch((e) => {
        console.error("CohortTimeline: Kohortengröße konnte nicht ermittelt werden für " + cohort.name, e);
        i2b2.CohortTimeline.renderStatus(`Größe der Kohorte "${cohort.name}" konnte nicht ermittelt werden.`, "status-error");
        return {size: null, sizeStatus: "error"};
    }).then((result) => {
        // the cohort may have been removed in the meantime
        const current = i2b2.model.cohorts.find((c) => c.id === cohortId);
        if (!current) return;
        Object.assign(current, result);
        i2b2.CohortTimeline.saveState();
        i2b2.CohortTimeline.renderInputs();
    });
};

// ---------------------------------------------------------------------------------------
// patient set lookup: every node of a query in the history (QM > QI > PRC/PRS) resolves
// to the PATIENTSET result of that query run, so the cohort is always a fixed patient set
i2b2.CohortTimeline.findPatientSet = async function(qiId) {
    const xmlStr = await i2b2.ajax.CRC.getQueryResultInstanceList_fromQueryInstanceId({qi_key_value: qiId});
    const instances = parseXmlString(xmlStr).getElementsByTagName("query_result_instance");
    for (const inst of instances) {
        const typeEl = inst.getElementsByTagName("query_result_type")[0];
        if (!typeEl || firstTagText(typeEl, "name") !== "PATIENTSET") continue;
        const statusEl = inst.getElementsByTagName("query_status_type")[0];
        const status = statusEl ? firstTagText(statusEl, "name") : undefined;
        if (!TERMINAL_SUCCESS_STATES.includes(status)) {
            throw new Error(`Die Patientengruppe ist nicht fertig berechnet (Status ${status}).`);
        }
        return {id: childText(inst, "result_instance_id"), description: childText(inst, "description")};
    }
    return null;
};

i2b2.CohortTimeline.findQueryInstanceIds = async function(qmId) {
    const xmlStr = await i2b2.ajax.CRC.getQueryInstanceList_fromQueryMasterId({qm_key_value: qmId});
    const instances = Array.from(parseXmlString(xmlStr).getElementsByTagName("query_instance"));
    // newest run first, so a re-run query uses its latest patient set
    instances.sort((a, b) => String(childText(b, "start_date")).localeCompare(String(childText(a, "start_date"))));
    return instances.map((inst) => childText(inst, "query_instance_id"));
};

i2b2.CohortTimeline.resolvePatientSet = async function(sdxData) {
    const type = sdxData.sdxInfo.sdxType;
    const key = String(sdxData.sdxInfo.sdxKeyValue);
    if (type === "PRS") return {id: key, description: sdxData.origData.titleCRC || sdxData.origData.title};

    let qiIds;
    if (type === "QM") {
        qiIds = await i2b2.CohortTimeline.findQueryInstanceIds(key);
    } else if (type === "QI") {
        qiIds = [key];
    } else if (type === "PRC") {
        if (!sdxData.origData.QI_id) throw new Error("Zu dieser Patientenanzahl wurde keine zugehörige Abfrage gefunden.");
        qiIds = [String(sdxData.origData.QI_id)];
    } else {
        throw new Error(`Nicht unterstützter Typ: ${type}`);
    }

    for (const qiId of qiIds) {
        const patientSet = await i2b2.CohortTimeline.findPatientSet(qiId);
        if (patientSet) return patientSet;
    }
    throw new Error('Diese Abfrage hat keine Patientengruppe erzeugt. Bitte die Abfrage mit dem Ergebnistyp "Patientengruppe" ausführen.');
};

// ---------------------------------------------------------------------------------------
// state
i2b2.CohortTimeline.saveState = function() {
    i2b2.state.save();
};

i2b2.CohortTimeline.initModel = function() {
    const model = i2b2.model;
    const currentYear = new Date().getFullYear();
    if (model.cohorts === undefined) model.cohorts = [];
    if (model.concepts === undefined) model.concepts = [];
    if (model.combineMode === undefined) model.combineMode = "separate";
    if (model.granularity === undefined) model.granularity = "year";
    if (model.startYear === undefined) model.startYear = currentYear - 4;
    if (model.endYear === undefined) model.endYear = currentYear;
    if (model.chartType === undefined) model.chartType = "line";
    if (model.measure === undefined) model.measure = "count";
    if (model.axisScale === undefined) model.axisScale = "linear";
    // runs saved by earlier plugin versions may be incomplete, so they are discarded
    if (model.run === undefined || (model.run && !model.run.definition)) model.run = null;
    delete model.isRunning;
    delete model.yScale;
    if (!model.run || !model.zoom) model.zoom = model.run ? {start: 0, end: model.run.buckets.length - 1} : null;
    if (!STEPS.includes(model.step) || !model.run) model.step = model.run ? "visualization" : "selection";

    model.cohorts.forEach((c) => { c.name = cohortDisplayName(c.name); });
    model.cohorts.filter((c) => c.sizeStatus === "pending").forEach((c) => i2b2.CohortTimeline.fetchCohortSize(c.id));
};

i2b2.CohortTimeline.inputsChanged = function() {
    i2b2.CohortTimeline.saveState();
    i2b2.CohortTimeline.renderStatus("", "");
    i2b2.CohortTimeline.renderInputs();
};

// results are kept when switching back to the specification; they are only replaced by the next run
i2b2.CohortTimeline.goToStep = function(step) {
    if (step === i2b2.model.step || (step !== "selection" && !i2b2.model.run)) return;
    i2b2.model.step = step;
    i2b2.CohortTimeline.saveState();
    i2b2.CohortTimeline.renderStatus("", "");
    i2b2.CohortTimeline.renderAll();
    window.scrollTo(0, 0);
};

// ---------------------------------------------------------------------------------------
// rendering: selection step
i2b2.CohortTimeline.renderChips = function(containerId, placeholderId, items, renderMeta, onRemove) {
    const content = document.getElementById(containerId);
    document.getElementById(placeholderId).classList.toggle("d-none", items.length > 0);
    content.innerHTML = items.map((item) => `<span class="chip">${truncatedHtml(item.name)}${renderMeta(item)}` +
        `<button class="remove-btn" data-key="${escapeXml(item.id || item.key)}" title="Entfernen">&times;</button></span>`
    ).join("");
    content.querySelectorAll(".remove-btn").forEach((btn) => {
        btn.addEventListener("click", () => onRemove(btn.dataset.key));
    });
};

i2b2.CohortTimeline.renderCohortSize = function(cohort) {
    if (cohort.sizeStatus === "ok") return `<span class="chip-meta">n = ${formatNumber(cohort.size)}</span>`;
    if (cohort.sizeStatus === "error") return '<span class="chip-meta chip-error">n = Fehler</span>';
    return '<span class="chip-meta">n = ...</span>';
};

i2b2.CohortTimeline.longRunHint = function(total) {
    return total >= i2b2.CohortTimeline.cfg.longRunHintQueries
        ? "Die Berechnung umfasst viele Abfragen und kann mehrere Minuten dauern."
        : "";
};

i2b2.CohortTimeline.renderInputs = function() {
    const model = i2b2.model;
    const cfg = i2b2.CohortTimeline.cfg;
    const running = i2b2.CohortTimeline.job !== null;
    i2b2.CohortTimeline.renderChips("cohort-chips", "cohort-drop-ph", model.cohorts,
        i2b2.CohortTimeline.renderCohortSize, i2b2.CohortTimeline.removeCohort);
    i2b2.CohortTimeline.renderChips("concept-chips", "concept-drop-ph", model.concepts,
        () => "", i2b2.CohortTimeline.removeConcept);
    document.getElementById("cohort-limit").textContent = `(max. ${cfg.maxCohorts})`;
    document.getElementById("concept-limit").textContent = `(max. ${cfg.maxConcepts})`;
    document.getElementById("selection-fieldset").disabled = running;
    document.getElementById("run-row").classList.toggle("d-none", running);
    document.getElementById("progress-panel").classList.toggle("d-none", !running);

    const plan = i2b2.CohortTimeline.plannedQueryCount();
    const validRange = Number.isFinite(model.startYear) && Number.isFinite(model.endYear);
    const sizesReady = model.cohorts.every((c) => c.sizeStatus === "ok");
    const showCount = validRange && plan.total > 0;
    document.getElementById("queryCount").textContent = showCount ? `${plan.total} Abfragen (max. ${cfg.maxQueries})` : "";
    const hint = showCount ? i2b2.CohortTimeline.longRunHint(plan.total) : "";
    const hintEl = document.getElementById("longRunHint");
    hintEl.textContent = hint;
    hintEl.classList.toggle("d-none", hint === "");
    document.getElementById("runBtn").disabled = running || !validRange || !sizesReady ||
        model.cohorts.length === 0 || model.concepts.length === 0;
};

i2b2.CohortTimeline.renderProgress = function(job) {
    if (i2b2.CohortTimeline.job !== job) return;
    const percent = Math.round(100 * job.completed / job.total);
    const bar = document.getElementById("progress-bar");
    bar.style.width = `${percent}%`;
    document.getElementById("progress").setAttribute("aria-valuenow", String(percent));
    document.getElementById("progress-text").textContent = `${job.completed} von ${job.total} Abfragen (${percent} %)`;

    const elapsed = Date.now() - job.startedAt;
    // until every worker has returned once, the other queries in flight are assumed to finish at the same pace
    const parallel = Math.min(i2b2.CohortTimeline.cfg.concurrency, job.total);
    const remaining = elapsed / Math.max(job.completed, parallel) * (job.total - job.completed);
    document.getElementById("progress-eta").textContent = job.completed === 0
        ? `· vergangen ${formatDuration(elapsed)} · Restzeit wird ermittelt ...`
        : `· vergangen ${formatDuration(elapsed)} · noch ca. ${formatDuration(remaining)}`;

    const hint = i2b2.CohortTimeline.longRunHint(job.total);
    const hintEl = document.getElementById("progressHint");
    hintEl.textContent = hint;
    hintEl.classList.toggle("d-none", hint === "");
};

i2b2.CohortTimeline.renderStatus = function(text, cssClass) {
    const el = document.getElementById("statusArea");
    el.textContent = text || "";
    el.className = cssClass || "";
};

i2b2.CohortTimeline.renderStepper = function() {
    const {step, run} = i2b2.model;
    document.querySelectorAll(".stepper [data-step]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.step === step);
        btn.disabled = btn.dataset.step !== "selection" && !run;
        btn.setAttribute("aria-current", btn.dataset.step === step ? "step" : "false");
    });
    document.getElementById("step-selection").classList.toggle("d-none", step !== "selection");
    document.getElementById("step-results").classList.toggle("d-none", step === "selection");
    document.getElementById("view-visualization").classList.toggle("d-none", step !== "visualization");
    document.getElementById("view-report").classList.toggle("d-none", step !== "report");
    document.querySelectorAll("#step-results .chart-only").forEach((el) => el.classList.toggle("d-none", step !== "visualization"));
};

i2b2.CohortTimeline.renderAll = function() {
    i2b2.CohortTimeline.renderStepper();
    if (i2b2.model.step === "selection") {
        i2b2.CohortTimeline.disposeCharts();
        i2b2.CohortTimeline.renderInputs();
        if (i2b2.CohortTimeline.job) i2b2.CohortTimeline.renderProgress(i2b2.CohortTimeline.job);
    } else {
        i2b2.CohortTimeline.renderResults();
    }
};

// ---------------------------------------------------------------------------------------
// rendering: result steps (visualization, report)
i2b2.CohortTimeline.charts = [];

i2b2.CohortTimeline.formatCell = function(cell) {
    if (cell.status === "masked") return "<" + i2b2.CohortTimeline.cfg.smallCounts;
    return formatNumber(cell.count);
};

i2b2.CohortTimeline.isRelative = function() {
    return i2b2.model.measure !== "count";
};

i2b2.CohortTimeline.relativeValue = function(cell, cohort) {
    if (cell.status !== "ok") return null;
    return MEASURES[i2b2.model.measure].value(cell.count, cohort.size);
};

// masked counts and, on a log axis, zeros have no position on the value axis
i2b2.CohortTimeline.chartValue = function(cell, cohort) {
    const value = i2b2.CohortTimeline.relativeValue(cell, cohort);
    if (value === null) return null;
    if (i2b2.model.axisScale === "log" && !(value > 0)) return null;
    return value;
};

// cohorts in the order of the run's series; each group holds that cohort's series
i2b2.CohortTimeline.groupByCohort = function(series) {
    const groups = [];
    series.forEach((s) => {
        let group = groups.find((g) => g.cohort.id === s.cohort.id);
        if (!group) {
            group = {cohort: s.cohort, series: []};
            groups.push(group);
        }
        group.series.push(s);
    });
    return groups;
};

i2b2.CohortTimeline.cohortHeading = function(cohort) {
    return `${cohort.name} (n = ${formatNumber(cohort.size)})`;
};

i2b2.CohortTimeline.visibleBuckets = function() {
    const {run, zoom} = i2b2.model;
    return run.buckets.slice(zoom.start, zoom.end + 1);
};

// concept names are truncated on screen and shown in full in the printed report
i2b2.CohortTimeline.summaryRows = function(forReport) {
    const run = i2b2.model.run;
    const nameHtml = forReport ? escapeXml : truncatedHtml;
    const listHtml = (items) => `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
    const cohorts = i2b2.CohortTimeline.groupByCohort(run.series).map((g) => escapeXml(i2b2.CohortTimeline.cohortHeading(g.cohort)));
    const concepts = Array.from(new Set(run.series.flatMap((s) => s.concepts.map((c) => c.name)))).map(nameHtml);
    const combineMode = COMBINE_MODE_LABELS[run.definition.combineMode];
    const first = run.buckets[0].label;
    const last = run.buckets[run.buckets.length - 1].label;
    return [
        ["Kohorten", listHtml(cohorts)],
        [`Konzepte (${combineMode})`, listHtml(concepts)],
        ["Zeitraum", escapeXml(`${first} bis ${last} (Raster: ${GRANULARITY_LABELS[run.definition.granularity]}, ${run.buckets.length} Zeitfenster)`)]
    ];
};

i2b2.CohortTimeline.summaryHtml = function(rows) {
    return rows.map(([label, valueHtml]) => `<div><span class="summary-label">${label}:</span> ${valueHtml}</div>`).join("");
};

i2b2.CohortTimeline.renderSummary = function() {
    document.getElementById("run-summary").innerHTML =
        i2b2.CohortTimeline.summaryHtml(i2b2.CohortTimeline.summaryRows(false));
};

i2b2.CohortTimeline.renderChartNote = function() {
    const run = i2b2.model.run;
    let hidden = 0;
    run.series.forEach((s) => run.buckets.forEach((b) => {
        if (i2b2.CohortTimeline.chartValue(run.cells[s.id][b.label], s.cohort) === null) hidden++;
    }));
    document.getElementById("chartNote").textContent = hidden === 0 ? "" : i2b2.model.axisScale === "log"
        ? `${hidden} Werte (Nullwerte bzw. maskierte Kleinzahlen) werden in dieser Darstellung nicht angezeigt.`
        : `${hidden} maskierte Kleinzahlen werden im Diagramm nicht angezeigt.`;
};

i2b2.CohortTimeline.renderResults = function() {
    const model = i2b2.model;
    ["chartType", "measure", "axisScale"].forEach((id) => { document.getElementById(id).value = model[id]; });
    i2b2.CohortTimeline.renderSummary();
    if (model.step === "visualization") {
        i2b2.CohortTimeline.renderChartNote();
        i2b2.CohortTimeline.renderCharts();
    } else {
        i2b2.CohortTimeline.disposeCharts();
        i2b2.CohortTimeline.renderTable();
    }
};

function niceCeil(value) {
    const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
    return [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((v) => v >= value);
}

// all panels share one value axis within the zoomed window, so they stay directly comparable
i2b2.CohortTimeline.sharedYExtent = function() {
    const run = i2b2.model.run;
    const visible = i2b2.CohortTimeline.visibleBuckets();
    const values = run.series.flatMap((s) => visible.map((b) => i2b2.CohortTimeline.chartValue(run.cells[s.id][b.label], s.cohort)))
        .filter((v) => v !== null);
    if (values.length === 0) return {min: null, max: null};
    const max = Math.max(...values);
    if (i2b2.model.axisScale === "log") {
        const min = Math.pow(10, Math.floor(Math.log10(Math.min(...values))));
        const logMax = Math.pow(10, Math.ceil(Math.log10(max)));
        return {min: min, max: logMax > min ? logMax : min * 10};
    }
    return {min: 0, max: max > 0 ? niceCeil(max) : 1};
};

i2b2.CohortTimeline.tooltipFormatter = function(group) {
    const measure = MEASURES[i2b2.model.measure];
    const run = i2b2.model.run;
    return (params) => {
        const bucketLabel = params[0].axisValue;
        const lines = params.map((p) => {
            const s = group.series[p.seriesIndex];
            const cell = run.cells[s.id][bucketLabel];
            let text = i2b2.CohortTimeline.formatCell(cell);
            const rel = i2b2.CohortTimeline.relativeValue(cell, s.cohort);
            if (i2b2.CohortTimeline.isRelative() && rel !== null) text += ` (${formatNumber(rel, measure.digits)}${measure.unit})`;
            return `<div class="tt-line">${p.marker}<span class="tt-name">${escapeXml(s.conceptLabel)}</span>` +
                `<b class="tt-value">${escapeXml(text)}</b></div>`;
        });
        // limited here rather than on the tooltip box, which the legend tooltip shares
        return `<div style="max-width: ${TOOLTIP_MAX_WIDTH}px"><b>${escapeXml(bucketLabel)}</b>${lines.join("")}</div>`;
    };
};

i2b2.CohortTimeline.buildChartOption = function(group) {
    const model = i2b2.model;
    const run = model.run;
    const measure = MEASURES[model.measure];
    const isLog = model.axisScale === "log";
    const extent = i2b2.CohortTimeline.sharedYExtent();
    return {
        animation: false,
        backgroundColor: "#fff",
        title: {text: i2b2.CohortTimeline.cohortHeading(group.cohort), left: 10, top: 16, textStyle: {fontSize: 14}},
        legend: {
            type: "scroll",
            top: 46,
            left: 10,
            right: 10,
            data: group.series.map((s) => s.conceptLabel),
            textStyle: {width: LEGEND_ITEM_WIDTH, overflow: "truncate"},
            // own formatter, otherwise the axis tooltip formatter of the chart would be applied
            tooltip: {show: true, formatter: (p) => escapeXml(p.name)}
        },
        grid: {top: 118, left: 70, right: 30, bottom: 75},
        tooltip: {trigger: "axis", formatter: i2b2.CohortTimeline.tooltipFormatter(group)},
        xAxis: {type: "category", data: run.buckets.map((b) => b.label), boundaryGap: model.chartType === "bar"},
        yAxis: {
            type: isLog ? "log" : "value",
            name: measure.label + (isLog ? " (log)" : ""),
            nameTextStyle: {align: "left"},
            nameGap: 18,
            min: extent.min,
            max: extent.max,
            axisLabel: {formatter: (v) => formatNumber(v, measure.digits)}
        },
        dataZoom: [{type: "slider", xAxisIndex: 0, startValue: model.zoom.start, endValue: model.zoom.end, bottom: 15, height: 22}],
        series: group.series.map((s) => ({
            name: s.conceptLabel,
            type: model.chartType,
            color: i2b2.CohortTimeline.getConceptColor(s.colorIndex),
            symbolSize: 7,
            data: run.buckets.map((b) => {
                const value = i2b2.CohortTimeline.chartValue(run.cells[s.id][b.label], s.cohort);
                return value === null ? "-" : value;
            })
        }))
    };
};

i2b2.CohortTimeline.disposeCharts = function() {
    i2b2.CohortTimeline.charts.forEach(({chart}) => chart.dispose());
    i2b2.CohortTimeline.charts = [];
};

i2b2.CohortTimeline.renderCharts = function() {
    i2b2.CohortTimeline.disposeCharts();
    i2b2.CohortTimeline.pixelRatio = window.devicePixelRatio;
    const container = document.getElementById("charts");
    const groups = i2b2.CohortTimeline.groupByCohort(i2b2.model.run.series);
    container.innerHTML = groups.map((g, idx) =>
        '<div class="chart-panel">' +
            '<div class="panel-toolbar">' +
                `<button class="btn btn-sm btn-outline-secondary" data-export="png" data-idx="${idx}" title="Diagramm als PNG exportieren">PNG exportieren</button>` +
                `<button class="btn btn-sm btn-outline-secondary" data-export="svg" data-idx="${idx}" title="Diagramm als SVG exportieren">SVG exportieren</button>` +
            "</div>" +
            '<div class="chart-canvas"></div>' +
        "</div>").join("");

    const canvases = container.querySelectorAll(".chart-canvas");
    groups.forEach((group, idx) => {
        const chart = echarts.init(canvases[idx]);
        chart.group = CHART_GROUP;
        chart.setOption(i2b2.CohortTimeline.buildChartOption(group));
        chart.on("datazoom", () => i2b2.CohortTimeline.onZoom(chart));
        i2b2.CohortTimeline.charts.push({chart, cohort: group.cohort});
    });
    echarts.connect(CHART_GROUP);

    container.querySelectorAll("[data-export]").forEach((btn) => {
        const entry = i2b2.CohortTimeline.charts[Number(btn.dataset.idx)];
        const exportFn = btn.dataset.export === "png" ? i2b2.CohortTimeline.exportPng : i2b2.CohortTimeline.exportSvg;
        btn.addEventListener("click", () => i2b2.CohortTimeline.runExport(() => exportFn(entry)));
    });
};

// browser zoom changes the device pixel ratio, which ECharts only reads on init,
// so the charts are rebuilt instead of resized to stay sharp
i2b2.CohortTimeline.onResize = function() {
    if (i2b2.CohortTimeline.charts.length === 0) return;
    if (window.devicePixelRatio !== i2b2.CohortTimeline.pixelRatio) {
        i2b2.CohortTimeline.renderCharts();
    } else {
        i2b2.CohortTimeline.charts.forEach(({chart}) => chart.resize());
    }
};

// connected charts all emit "datazoom" for one user action, so updates are batched per frame
i2b2.CohortTimeline.onZoom = function(chart) {
    const dz = chart.getOption().dataZoom[0];
    const lastIndex = i2b2.model.run.buckets.length - 1;
    const toIndex = (value, percent) => Number.isInteger(value) ? value : Math.round(percent / 100 * lastIndex);
    const zoom = {start: toIndex(dz.startValue, dz.start), end: toIndex(dz.endValue, dz.end)};
    const current = i2b2.model.zoom;
    if (current.start === zoom.start && current.end === zoom.end) return;
    i2b2.model.zoom = zoom;
    if (i2b2.CohortTimeline.zoomFrame) return;
    i2b2.CohortTimeline.zoomFrame = requestAnimationFrame(() => {
        i2b2.CohortTimeline.zoomFrame = null;
        if (!i2b2.model.run) return;
        const extent = i2b2.CohortTimeline.sharedYExtent();
        i2b2.CohortTimeline.charts.forEach(({chart}) => chart.setOption({yAxis: {min: extent.min, max: extent.max}}));
        i2b2.CohortTimeline.saveState();
    });
};

// one column per series; relative measures add a second column with the relative value
i2b2.CohortTimeline.tableColumns = function() {
    const relative = i2b2.CohortTimeline.isRelative();
    return i2b2.CohortTimeline.groupByCohort(i2b2.model.run.series).map((g) => ({
        cohort: g.cohort,
        columns: g.series.flatMap((s) => relative ? [{series: s, kind: "count"}, {series: s, kind: "relative"}] : [{series: s, kind: "count"}])
    }));
};

i2b2.CohortTimeline.columnHeader = function(col) {
    return col.kind === "count" ? col.series.conceptLabel : `${col.series.conceptLabel} (${MEASURES[i2b2.model.measure].label})`;
};

i2b2.CohortTimeline.columnValue = function(col, bucket, forCsv) {
    const cell = i2b2.model.run.cells[col.series.id][bucket.label];
    if (col.kind === "count") return forCsv && cell.status === "ok" ? cell.count : i2b2.CohortTimeline.formatCell(cell);
    const value = i2b2.CohortTimeline.relativeValue(cell, col.series.cohort);
    if (value === null) return "";
    const measure = MEASURES[i2b2.model.measure];
    return forCsv ? formatNumber(value, measure.digits).replace(/\./g, "") : formatNumber(value, measure.digits) + measure.unit;
};

i2b2.CohortTimeline.tableHtml = function(tableGroup, buckets, nameHtml) {
    const header = tableGroup.columns.map((col) =>
        `<th style="border-bottom: 3px solid ${i2b2.CohortTimeline.getConceptColor(col.series.colorIndex)}">${nameHtml(i2b2.CohortTimeline.columnHeader(col))}</th>`
    ).join("");
    const rows = buckets.map((b) => `<tr><td>${escapeXml(b.label)}</td>` +
        tableGroup.columns.map((col) => `<td>${escapeXml(i2b2.CohortTimeline.columnValue(col, b, false))}</td>`).join("") + "</tr>"
    ).join("");
    return `<table class="result-table"><thead><tr><th>Zeitraum</th>${header}</tr></thead><tbody>${rows}</tbody></table>`;
};

i2b2.CohortTimeline.rangeLabel = function(buckets) {
    return `${buckets[0].label} bis ${buckets[buckets.length - 1].label}`;
};

// one table per cohort, like the charts
i2b2.CohortTimeline.renderTable = function() {
    const visible = i2b2.CohortTimeline.visibleBuckets();
    document.getElementById("table-range").textContent = `(${i2b2.CohortTimeline.rangeLabel(visible)}, Zeitraum wie in der Visualisierung gewählt)`;
    document.getElementById("tables").innerHTML = i2b2.CohortTimeline.tableColumns().map((g) =>
        `<h6 class="table-title">${escapeXml(i2b2.CohortTimeline.cohortHeading(g.cohort))}</h6>` +
        `<div class="table-scroll">${i2b2.CohortTimeline.tableHtml(g, visible, truncatedHtml)}</div>`
    ).join("");
};

// ---------------------------------------------------------------------------------------
// export
i2b2.CohortTimeline.exportFileName = function(suffix, extension) {
    const safeSuffix = suffix.replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^_+|_+$/g, "").slice(0, 60);
    return `cohort-coverage-explorer_${safeSuffix}_${new Date().toISOString().slice(0, 10)}.${extension}`;
};

// the table export follows the table, i.e. the zoomed time window and the selected measure
i2b2.CohortTimeline.exportCsv = function() {
    const csvField = (value) => `"${String(value).replace(/"/g, '""')}"`;
    const columns = i2b2.CohortTimeline.tableColumns().flatMap((g) => g.columns);
    const rows = [
        ["Kohorte", ...columns.map((col) => col.series.cohort.name)],
        ["Kohortengröße", ...columns.map((col) => col.series.cohort.size)],
        ["Zeitraum / Konzept", ...columns.map(i2b2.CohortTimeline.columnHeader)],
        ...i2b2.CohortTimeline.visibleBuckets().map((b) => [b.label, ...columns.map((col) => i2b2.CohortTimeline.columnValue(col, b, true))])
    ];
    // semicolon separator and BOM so German Excel opens it correctly
    const csv = "﻿" + rows.map((row) => row.map(csvField).join(";")).join("\r\n");
    downloadBlob(new Blob([csv], {type: "text/csv;charset=utf-8"}), i2b2.CohortTimeline.exportFileName("tabelle", "csv"));
};

i2b2.CohortTimeline.exportPng = function({chart, cohort}) {
    const url = chart.getDataURL({type: "png", pixelRatio: 2, backgroundColor: "#fff", excludeComponents: ["dataZoom"]});
    downloadHref(url, i2b2.CohortTimeline.exportFileName(cohort.name, "png"));
};

// the on-screen charts render to canvas; a throwaway SVG renderer produces the vector export
// a hidden dataZoom still restricts the chart to the zoomed time window
i2b2.CohortTimeline.renderSvg = function(option, width, height) {
    option.dataZoom.forEach((dz) => { dz.show = false; });
    delete option.tooltip;
    const svgChart = echarts.init(null, null, {renderer: "svg", ssr: true, width, height});
    try {
        svgChart.setOption(option);
        return svgChart.renderToSVGString();
    } finally {
        svgChart.dispose();
    }
};

i2b2.CohortTimeline.exportSvg = function({chart, cohort}) {
    const markup = i2b2.CohortTimeline.renderSvg(chart.getOption(), chart.getWidth(), chart.getHeight());
    downloadBlob(new Blob([markup], {type: "image/svg+xml"}), i2b2.CohortTimeline.exportFileName(cohort.name, "svg"));
};

// the report is printed via the browser's print dialog, where the user can save it as PDF;
// like the table it covers the zoomed time window and the selected measure
i2b2.CohortTimeline.printReport = async function() {
    const model = i2b2.model;
    const visible = i2b2.CohortTimeline.visibleBuckets();
    const rows = [
        ...i2b2.CohortTimeline.summaryRows(true),
        ["Zeitraum im Bericht", escapeXml(i2b2.CohortTimeline.rangeLabel(visible))],
        ["Bezugsgröße", escapeXml(MEASURES[model.measure].label)],
        ["Diagramm", escapeXml(`${model.chartType === "bar" ? "Balken" : "Linien"}, Skala ${model.axisScale === "log" ? "logarithmisch" : "linear"}`)]
    ];
    const tableGroups = i2b2.CohortTimeline.tableColumns();
    const sections = i2b2.CohortTimeline.groupByCohort(model.run.series).map((group, idx) => {
        const option = i2b2.CohortTimeline.buildChartOption(group);
        option.grid.bottom = 40;
        const svg = i2b2.CohortTimeline.renderSvg(option, REPORT_CHART_SIZE.width, REPORT_CHART_SIZE.height);
        // as <img>, so element ids inside the SVGs of different charts can't collide
        return '<section class="report-cohort">' +
            `<h2>${escapeXml(i2b2.CohortTimeline.cohortHeading(group.cohort))}</h2>` +
            `<img class="report-chart" alt="" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}">` +
            i2b2.CohortTimeline.tableHtml(tableGroups[idx], visible, escapeXml) +
            "</section>";
    });

    const report = document.getElementById("print-report");
    report.innerHTML = `<h1>Cohort Coverage Explorer: Bericht</h1>` +
        `<p class="report-date">Erstellt am ${new Date().toLocaleString("de-DE")}</p>` +
        `<div class="report-summary">${i2b2.CohortTimeline.summaryHtml(rows)}</div>` +
        sections.join("");
    await Promise.all(Array.from(report.querySelectorAll("img")).map((img) => img.decode()));

    const title = document.title;
    document.title = i2b2.CohortTimeline.exportFileName("bericht", "pdf").replace(/\.pdf$/, "");
    window.addEventListener("afterprint", () => {
        document.title = title;
        report.innerHTML = "";
    }, {once: true});
    window.print();
};

i2b2.CohortTimeline.runExport = function(exportFn) {
    try {
        exportFn();
    } catch (e) {
        console.error("CohortTimeline: Export fehlgeschlagen", e);
        i2b2.CohortTimeline.renderStatus("Export fehlgeschlagen: " + e.message, "status-error");
    }
};

// ---------------------------------------------------------------------------------------
// drop handlers
i2b2.CohortTimeline.inputsLocked = function() {
    if (!i2b2.CohortTimeline.cfg) {
        i2b2.CohortTimeline.renderStatus("Plugin ist noch nicht initialisiert.", "status-error");
        return true;
    }
    if (i2b2.model.step !== "selection") return true;
    if (!i2b2.CohortTimeline.job) return false;
    i2b2.CohortTimeline.renderStatus("Während einer Berechnung können keine Eingaben geändert werden.", "status-error");
    return true;
};

i2b2.CohortTimeline.cohortLimitReached = function() {
    const max = i2b2.CohortTimeline.cfg.maxCohorts;
    if (i2b2.model.cohorts.length < max) return false;
    i2b2.CohortTimeline.renderStatus(`Maximal ${max} Kohorten gleichzeitig - bitte zuerst eine entfernen.`, "status-error");
    return true;
};

i2b2.CohortTimeline.cohortDropHandler = function(sdxData) {
    if (i2b2.CohortTimeline.inputsLocked() || i2b2.CohortTimeline.cohortLimitReached()) return;
    i2b2.CohortTimeline.renderStatus("Patientengruppe wird ermittelt...", "status-running");

    i2b2.CohortTimeline.resolvePatientSet(sdxData).then((patientSet) => {
        // re-check: a run may have started or another drop resolved in the meantime
        if (i2b2.CohortTimeline.inputsLocked() || i2b2.CohortTimeline.cohortLimitReached()) return;
        if (i2b2.model.cohorts.some((c) => c.id === patientSet.id)) {
            i2b2.CohortTimeline.renderStatus("Diese Patientengruppe ist bereits hinzugefügt.", "status-error");
            return;
        }
        i2b2.model.cohorts.push({
            id: patientSet.id,
            name: cohortDisplayName(patientSet.description || sdxData.sdxInfo.sdxDisplayName),
            size: null,
            sizeStatus: "pending"
        });
        i2b2.CohortTimeline.fetchCohortSize(patientSet.id);
        i2b2.CohortTimeline.inputsChanged();
    }).catch((e) => {
        console.error("CohortTimeline: Patientengruppe konnte nicht ermittelt werden", e);
        i2b2.CohortTimeline.renderStatus(e.message, "status-error");
    });
};

i2b2.CohortTimeline.removeCohort = function(id) {
    if (i2b2.CohortTimeline.inputsLocked()) return;
    i2b2.model.cohorts = i2b2.model.cohorts.filter((c) => c.id !== id);
    i2b2.CohortTimeline.inputsChanged();
};

i2b2.CohortTimeline.conceptDropHandler = function(sdxData) {
    if (i2b2.CohortTimeline.inputsLocked()) return;
    if (sdxData.origData && sdxData.origData.isModifier) {
        i2b2.CohortTimeline.renderStatus("Modifikatoren werden derzeit nicht unterstützt.", "status-error");
        return;
    }
    const key = sdxData.sdxInfo.sdxKeyValue;
    if (i2b2.model.concepts.some((c) => c.key === key)) {
        i2b2.CohortTimeline.renderStatus("Dieses Konzept ist bereits hinzugefügt.", "status-error");
        return;
    }
    if (i2b2.model.concepts.length >= i2b2.CohortTimeline.cfg.maxConcepts) {
        i2b2.CohortTimeline.renderStatus(
            `Maximal ${i2b2.CohortTimeline.cfg.maxConcepts} Konzepte gleichzeitig - bitte zuerst eines entfernen.`,
            "status-error"
        );
        return;
    }
    i2b2.model.concepts.push({
        key: key,
        name: sdxData.origData.name,
        tooltip: sdxData.origData.tooltip,
        level: sdxData.origData.level,
        synonym_cd: sdxData.origData.synonym_cd
    });
    i2b2.CohortTimeline.inputsChanged();
};

i2b2.CohortTimeline.removeConcept = function(key) {
    if (i2b2.CohortTimeline.inputsLocked()) return;
    i2b2.model.concepts = i2b2.model.concepts.filter((c) => c.key !== key);
    i2b2.CohortTimeline.inputsChanged();
};

// ---------------------------------------------------------------------------------------
// controls
i2b2.CohortTimeline.bindControls = function() {
    const model = i2b2.model;
    const bindSelect = (id, onChange) => {
        const el = document.getElementById(id);
        el.value = model[id];
        el.addEventListener("change", (e) => {
            model[id] = e.target.value;
            onChange();
        });
    };
    const bindYear = (id) => {
        const el = document.getElementById(id);
        el.value = model[id];
        el.addEventListener("change", (e) => {
            model[id] = parseInt(e.target.value, 10);
            i2b2.CohortTimeline.inputsChanged();
        });
    };
    const rerenderResults = () => {
        i2b2.CohortTimeline.saveState();
        i2b2.CohortTimeline.renderResults();
    };

    bindSelect("combineMode", i2b2.CohortTimeline.inputsChanged);
    bindSelect("granularity", i2b2.CohortTimeline.inputsChanged);
    bindYear("startYear");
    bindYear("endYear");
    bindSelect("chartType", rerenderResults);
    bindSelect("measure", rerenderResults);
    bindSelect("axisScale", rerenderResults);

    document.getElementById("runBtn").addEventListener("click", i2b2.CohortTimeline.runAll);
    document.getElementById("cancelBtn").addEventListener("click", i2b2.CohortTimeline.cancelRun);
    document.querySelectorAll(".stepper [data-step]").forEach((btn) => {
        btn.addEventListener("click", () => i2b2.CohortTimeline.goToStep(btn.dataset.step));
    });
    document.querySelectorAll("[data-goto]").forEach((btn) => {
        btn.addEventListener("click", () => i2b2.CohortTimeline.goToStep(btn.dataset.goto));
    });
    document.getElementById("exportCsvBtn").addEventListener("click", () => i2b2.CohortTimeline.runExport(i2b2.CohortTimeline.exportCsv));
    document.getElementById("printReportBtn").addEventListener("click", () => {
        i2b2.CohortTimeline.printReport().catch((e) => {
            console.error("CohortTimeline: Bericht konnte nicht erstellt werden", e);
            i2b2.CohortTimeline.renderStatus("Bericht konnte nicht erstellt werden: " + e.message, "status-error");
        });
    });
    window.addEventListener("resize", i2b2.CohortTimeline.onResize);
};

// ---------------------------------------------------------------------------------------
window.addEventListener("I2B2_SDX_READY", () => {
    ["QM", "QI", "PRC", "PRS"].forEach((type) => {
        i2b2.sdx.AttachType("cohort-drop", type);
        i2b2.sdx.setHandlerCustom("cohort-drop", type, "DropHandler", i2b2.CohortTimeline.cohortDropHandler);
    });
    i2b2.sdx.AttachType("concept-drop", "CONCPT");
    i2b2.sdx.setHandlerCustom("concept-drop", "CONCPT", "DropHandler", i2b2.CohortTimeline.conceptDropHandler);
});

window.addEventListener("I2B2_READY", () => {
    configPromise.then((cfg) => {
        i2b2.CohortTimeline.cfg = cfg;
        i2b2.CohortTimeline.initModel();
        i2b2.CohortTimeline.bindControls();
        i2b2.CohortTimeline.renderAll();
    }).catch((e) => {
        console.error("CohortTimeline: Initialisierung fehlgeschlagen", e);
        i2b2.CohortTimeline.renderStatus("Plugin konnte nicht initialisiert werden: " + e.message, "status-error");
    });
});
