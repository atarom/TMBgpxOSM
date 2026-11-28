window.TmbSimulation = (() => {
const model = {layer:null,route:null,date:"",trips:[],pseudoTurns:[],features:new Map(),time:0,min:0,max:0,speed:30,playing:false,frame:0,lastFrame:0,open:false,prepared:false};
const $ = (id) => document.getElementById(id);
const finite = Number.isFinite;
const { formatDateKey } = window.TmbGtfs;
const el = (tag, className = "", text) => {
	const e = document.createElement(tag);
	if (className) e.className = className;
	if (text !== undefined) e.textContent = text;
	return e;
};
let shapeVisible = () => true, closePopup = () => {};
const makeSimulationStyle = () => {
	const cache = new Map();
	return (feature) => {
		const label = String(feature.get("pseudoTurnLabel") || ""),
			waiting = feature.get("status") === "waiting",
			key = `${waiting ? "waiting" : "running"}:${label}`;
		if (!cache.has(key))
			cache.set(key, new ol.style.Style({
				image: new ol.style.Circle({
					radius: 16,
					fill: new ol.style.Fill({ color: waiting ? "#f5b700" : "#e30613" }),
					stroke: new ol.style.Stroke({ color: "#fff", width: 3 })
				}),
				text: new ol.style.Text({
					text: label,
					font: "800 10px Arial, Helvetica, sans-serif",
					fill: new ol.style.Fill({ color: waiting ? "#111" : "#fff" }),
					stroke: new ol.style.Stroke({ color: waiting ? "rgba(255,255,255,.35)" : "#9f0009", width: 1 })
				}),
				zIndex: waiting ? 1 : 2
			}));
		return cache.get(key);
	};
};
const simulationBusPopupContent = (feature) => {
	const status = feature.get("status"),
		pseudoTurn = feature.get("pseudoTurn"),
		trip = feature.get("trip"),
		nextTrip = feature.get("nextTrip"),
		root = el("div", "popup-body"),
		code = el("span", "popup-code", pseudoTurn ? pseudoTurn.label : "—"),
		body = el("div", "popup-copy");
	body.append(el("strong", "", `${feature.get("line") || ""} · pseudotorn ${pseudoTurn?.label || "—"}`));
	if (pseudoTurn) body.append(el("span", "popup-normal-label", pseudoTurn.label.startsWith("?") ? "Seqüència GTFS no comparable · identificador provisional" : "Numeració per seqüència GTFS"));
	if (status === "waiting" && nextTrip) {
		body.append(
			el("span", "popup-normal-label", "Espera estimada a terminal"),
			el("span", "popup-normal-label", `Pròxima sortida ${formatSimulationTime(nextTrip.startTime)} · ${nextTrip.headsign || "sentit programat"}`),
			el("span", "popup-normal-label", "Continuïtat inferida pel GTFS; no és un torn oficial de TMB")
		);
	} else if (trip) {
		body.append(
			el("span", "popup-normal-label", `En servei · ${trip.headsign || "sentit programat"}`),
			el("span", "popup-normal-label", `${formatSimulationTime(trip.startTime)}–${formatSimulationTime(trip.endTime)}`),
			el("span", "popup-normal-label", `Expedició ${trip.id}`)
		);
	}
	root.append(code, body);
	return root;
};
const formatSimulationTime = (value) => {
	const seconds = Math.max(0, Math.round(Number(value) || 0)),
		hours = Math.floor(seconds / 3600),
		minutes = Math.floor((seconds % 3600) / 60);
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
};
const simulationDateLabel = (key, today) => {
	const date = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8)))),
		weekday = new Intl.DateTimeFormat("ca-ES", { weekday: "short", timeZone: "UTC" }).format(date).replace(/\.$/, "");
	return `${weekday} ${formatDateKey(key)}${key === today ? " · avui" : ""}`;
};
const preferredSimulationDate = (route, requestedDate = "") => {
	const dates = route.simulationDates || [],
		today = route.simulationDate || "";
	if (requestedDate && dates.includes(requestedDate)) return requestedDate;
	if (today && dates.includes(today)) return today;
	return dates.find((date) => !today || date > today) || dates.at(-1) || "";
};
const barcelonaNow = () => {
	const values = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
		timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit",
		hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
	}).formatToParts(new Date()).map((part) => [part.type, part.value]));
	return {
		date: `${values.year}${values.month}${values.day}`,
		seconds: Number(values.hour) * 3600 + Number(values.minute) * 60 + Number(values.second)
	};
};
const previousDateKey = (key) => {
	const date = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8))) - 86400000);
	return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;
};
const currentSimulationTarget = (route) => {
	const now = barcelonaNow(),
		dates = route.simulationDates || [],
		previousDate = previousDateKey(now.date),
		previousTime = now.seconds + 86400,
		previousActive = dates.includes(previousDate) && (route.simulationTrips || []).some((trip) => trip.serviceDates?.has(previousDate) && trip.startTime <= previousTime && trip.endTime >= previousTime);
	if (previousActive) return { date: previousDate, time: previousTime };
	if (dates.includes(now.date)) return { date: now.date, time: now.seconds };
	return { date: preferredSimulationDate(route), time: null };
};
const populateSimulationDates = (route, selectedDate) => {
	const select = $("simulation-service-date"),
		today = route.simulationDate || "",
		options = (route.simulationDates || []).map((date) => {
			const option = document.createElement("option");
			option.value = date;
			option.textContent = simulationDateLabel(date, today);
			return option;
		});
	select.replaceChildren(...options);
	select.disabled = !options.length;
	if (selectedDate) select.value = selectedDate;
};
const simulationPathForShape = (shape) => {
	if (shape.simulationPath) return shape.simulationPath;
	const coordinates = shape.points
		.filter(([lat, lon]) => finite(lat) && finite(lon))
		.map(([lat, lon]) => ol.proj.fromLonLat([lon, lat])),
		cumulative = [0];
	for (let i = 1; i < coordinates.length; i++)
		cumulative.push(cumulative[i - 1] + Math.hypot(coordinates[i][0] - coordinates[i - 1][0], coordinates[i][1] - coordinates[i - 1][1]));
	shape.simulationPath = { coordinates, cumulative, total: cumulative.at(-1) || 0 };
	return shape.simulationPath;
};
const projectSimulationAnchor = (path, anchor, minimumSegment = 0) => {
	const point = ol.proj.fromLonLat([anchor.lon, anchor.lat]),
		coordinates = path.coordinates;
	if (coordinates.length < 2) return null;
	let best = null,
		bestSquared = Infinity;
	for (let i = Math.min(Math.max(0, minimumSegment), coordinates.length - 2); i < coordinates.length - 1; i++) {
		const a = coordinates[i],
			b = coordinates[i + 1],
			dx = b[0] - a[0],
			dy = b[1] - a[1],
			lengthSquared = dx * dx + dy * dy,
			t = lengthSquared ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lengthSquared)) : 0,
			x = a[0] + dx * t,
			y = a[1] + dy * t,
			distanceSquared = (point[0] - x) ** 2 + (point[1] - y) ** 2;
		if (distanceSquared >= bestSquared) continue;
		bestSquared = distanceSquared;
		best = {
			segment: i,
			distance: path.cumulative[i] + Math.sqrt(lengthSquared) * t
		};
	}
	return best;
};
const simulationCoordinateAtDistance = (path, value) => {
	const distance = Math.max(0, Math.min(path.total, value));
	if (!path.coordinates.length) return null;
	if (distance <= 0) return path.coordinates[0];
	if (distance >= path.total) return path.coordinates.at(-1);
	let low = 1,
		high = path.cumulative.length - 1;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (path.cumulative[middle] < distance) low = middle + 1;
		else high = middle;
	}
	const index = low,
		a = path.coordinates[index - 1],
		b = path.coordinates[index],
		start = path.cumulative[index - 1],
		span = path.cumulative[index] - start,
		t = span ? (distance - start) / span : 0;
	return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
};
const prepareSimulationTrip = (trip, shape) => {
	if (!shape || trip.anchors.length < 2) return null;
	const path = simulationPathForShape(shape);
	if (path.coordinates.length < 2 || !path.total) return null;
	let minimumSegment = 0,
		minimumDistance = 0;
	const anchors = [];
	for (const anchor of trip.anchors) {
		const projected = projectSimulationAnchor(path, anchor, minimumSegment);
		if (!projected) continue;
		minimumSegment = projected.segment;
		minimumDistance = Math.max(minimumDistance, projected.distance);
		anchors.push({
			...anchor,
			arrival: finite(anchor.arrival) ? anchor.arrival : anchor.departure,
			departure: finite(anchor.departure) ? anchor.departure : anchor.arrival,
			distance: minimumDistance
		});
	}
	if (anchors.length < 2) return null;
	return { ...trip, shape, path, anchors };
};
const simulationTripDistanceAtTime = (trip, time) => {
	if (time < trip.startTime || time > trip.endTime) return null;
	const anchors = trip.anchors;
	if (time <= anchors[0].departure) return anchors[0].distance;
	for (let i = 0; i < anchors.length - 1; i++) {
		const current = anchors[i],
			next = anchors[i + 1];
		if (time <= current.departure) return current.distance;
		if (time < next.arrival) {
			const span = next.arrival - current.departure,
				ratio = span > 0 ? (time - current.departure) / span : 1;
			return current.distance + (next.distance - current.distance) * Math.max(0, Math.min(1, ratio));
		}
		if (time <= next.departure) return next.distance;
	}
	return anchors.at(-1).distance;
};
const simulationAnchorDistance = (a, b) => {
	const x = ol.proj.fromLonLat([a.lon, a.lat]),
		y = ol.proj.fromLonLat([b.lon, b.lat]);
	return Math.hypot(x[0] - y[0], x[1] - y[1]);
};
const simulationTripSequence = (trip) => {
	const parts = String(trip.id || "").split(".");
	if (parts.length !== 5 || !/^\d+$/.test(parts[3])) return null;
	return { key: `${parts[0]}.${parts[1]}.${parts[2]}.${parts[4]}`, value: Number(parts[3]) };
};
const simulationLayoverKey = (previous, next) => JSON.stringify([previous.anchors.at(-1).stopId, previous.direction, next.direction]);
const simulationLayoverProfiles = (trips) => {
	const bySequence = new Map(), samples = new Map(), profiles = new Map();
	for (const trip of trips) {
		const sequence = simulationTripSequence(trip);
		if (sequence && Number.isSafeInteger(sequence.value)) bySequence.set(`${sequence.key}:${sequence.value}`, trip);
	}
	for (const previous of trips) {
		const sequence = simulationTripSequence(previous);
		if (!sequence) continue;
		const next = bySequence.get(`${sequence.key}:${sequence.value + 1}`);
		if (!next || previous.anchors.at(-1).stopId !== next.anchors[0].stopId) continue;
		const gap = next.startTime - previous.endTime;
		if (gap < 0 || gap > 2700) continue;
		const key = simulationLayoverKey(previous, next);
		if (!samples.has(key)) samples.set(key, []);
		samples.get(key).push(gap);
	}
	for (const [key, gaps] of samples) {
		if (gaps.length < 5) continue;
		gaps.sort((a, b) => a - b);
		const quantile = (q) => gaps[Math.floor((gaps.length - 1) * q)],
			median = quantile(.5),
			spread = quantile(.75) - quantile(.25),
			limit = Math.min(2700, quantile(.9) + Math.max(180, 2 * spread, median * .5));
		profiles.set(key, {median, limit});
	}
	return profiles;
};
const simulationContinuationCandidate = (previous, next, profiles) => {
	const end = previous.anchors.at(-1),
		start = next.anchors[0],
		gap = next.startTime - previous.endTime;
	if (gap < 0 || gap > 2700) return null;
	if (next.startTime === previous.startTime && (next.endTime < previous.endTime || (next.endTime === previous.endTime && next.id.localeCompare(previous.id) <= 0))) return null;
	const exactStop = end.stopId === start.stopId,
		changesDirection = previous.direction !== next.direction,
		distance = exactStop ? 0 : simulationAnchorDistance(end, start),
		profile = exactStop ? profiles.get(simulationLayoverKey(previous, next)) : null,
		previousSequence = simulationTripSequence(previous),
		nextSequence = simulationTripSequence(next),
		sequenceMatch = !!previousSequence && !!nextSequence && exactStop && (changesDirection || !!profile) && previousSequence.key === nextSequence.key && nextSequence.value === previousSequence.value + 1,
		defaultLimit = exactStop ? changesDirection ? sequenceMatch ? 1200 : 600 : 180 : 300,
		limit = profile ? Math.max(profile.limit, sequenceMatch && changesDirection ? defaultLimit : 0) : defaultLimit;
	if (gap > limit || (!exactStop && (!changesDirection || distance > 90))) return null;
	return { previous, next, exactStop, changesDirection, gap, distance, sequenceMatch, deviation: profile ? Math.abs(gap - profile.median) : gap, review: !sequenceMatch || (profile ? gap > profile.limit : gap > 600) };
};
const compareSimulationContinuations = (a, b) =>
	a.next.startTime - b.next.startTime ||
	Number(b.exactStop) - Number(a.exactStop) ||
	Number(b.changesDirection) - Number(a.changesDirection) ||
	a.gap - b.gap || a.distance - b.distance || a.previous.id.localeCompare(b.previous.id);
const simulationContinuationScore = (candidate) =>
	(candidate.exactStop ? 10000 : 0) +
	(candidate.changesDirection ? 5000 : 0) +
	(2700 - candidate.deviation) * 2 -
	Math.round(candidate.distance);
const assembleSimulationChains = (nodes, incoming, outgoing, byId) => {
	const groups = [], visited = new Set();
	for (const node of nodes) {
		if (incoming.has(node.id) || visited.has(node.id)) continue;
		const trips = [];
		let current = node;
		while (current && !visited.has(current.id)) {
			trips.push(...(current.trips || [current]));
			visited.add(current.id);
			current = byId.get(outgoing.get(current.id)) || null;
		}
		groups.push(trips);
	}
	for (const node of nodes)
		if (!visited.has(node.id)) groups.push([...(node.trips || [node])]);
	return groups;
};
const buildSimulationSequenceChains = (orderedTrips, candidates) => {
	const incoming = new Map(),
		outgoing = new Map(),
		tripById = new Map(orderedTrips.map((trip) => [trip.id, trip]));
	for (const candidate of candidates.filter((item) => item.sequenceMatch).sort(compareSimulationContinuations)) {
		if (incoming.has(candidate.next.id) || outgoing.has(candidate.previous.id)) continue;
		incoming.set(candidate.next.id, candidate.previous.id);
		outgoing.set(candidate.previous.id, candidate.next.id);
	}
	return assembleSimulationChains(orderedTrips, incoming, outgoing, tripById)
		.map((trips, id) => ({ id, trips }));
};
const simulationChainContinuation = (previousChain, nextChain, profiles) => {
	const candidate = simulationContinuationCandidate(previousChain.trips.at(-1), nextChain.trips[0], profiles);
	return candidate && !candidate.sequenceMatch ? candidate : null;
};
const matchSimulationChains = (chains, profiles) => {
	const options = new Map();
	for (const previousChain of chains) {
		const list = [];
		for (const nextChain of chains) {
			if (previousChain === nextChain) continue;
			const candidate = simulationChainContinuation(previousChain, nextChain, profiles);
			if (candidate) list.push({ nextId: nextChain.id, candidate, score: simulationContinuationScore(candidate) });
		}
		list.sort((a, b) => b.score - a.score || compareSimulationContinuations(a.candidate, b.candidate));
		options.set(previousChain.id, list);
	}
	const matchedStart = new Map();
	const assign = (previousId, seen) => {
		for (const option of options.get(previousId) || []) {
			if (seen.has(option.nextId)) continue;
			seen.add(option.nextId);
			const currentPrevious = matchedStart.get(option.nextId);
			if (currentPrevious === undefined || assign(currentPrevious, seen)) {
				matchedStart.set(option.nextId, previousId);
				return true;
			}
		}
		return false;
	};
	const order = [...chains].sort((a, b) => {
		const aScore = options.get(a.id)?.[0]?.score || -Infinity,
			bScore = options.get(b.id)?.[0]?.score || -Infinity;
		return bScore - aScore || a.trips.at(-1).endTime - b.trips.at(-1).endTime || a.id - b.id;
	});
	for (const chain of order) assign(chain.id, new Set());
	const outgoing = new Map(),
		incoming = new Map();
	for (const [nextId, previousId] of matchedStart) {
		outgoing.set(previousId, nextId);
		incoming.set(nextId, previousId);
	}
	return { outgoing, incoming };
};
const buildSimulationPseudoTurns = (trips) => {
	const profiles = simulationLayoverProfiles(trips),
		orderedTrips = [...trips].sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime || a.id.localeCompare(b.id)),
		candidates = [];
	for (let nextIndex = 0; nextIndex < orderedTrips.length; nextIndex++)
		for (let previousIndex = 0; previousIndex < nextIndex; previousIndex++) {
			const candidate = simulationContinuationCandidate(orderedTrips[previousIndex], orderedTrips[nextIndex], profiles);
			if (candidate) candidates.push(candidate);
		}
	const chains = buildSimulationSequenceChains(orderedTrips, candidates),
		{ outgoing, incoming } = matchSimulationChains(chains, profiles),
		chainById = new Map(chains.map((chain) => [chain.id, chain]));
	return assembleSimulationChains(chains, incoming, outgoing, chainById)
		.map((trips, index) => {
			const reviewGaps = [];
			for (let i = 1; i < trips.length; i++) {
				const candidate = simulationContinuationCandidate(trips[i - 1], trips[i], profiles);
				if (candidate?.review) reviewGaps.push(candidate.gap);
			}
			return { id: index + 1, label: "", trips, reviewGaps };
		});
};
const simulationPseudoTurnStateAtTime = (pseudoTurn, time) => {
	for (let i = 0; i < pseudoTurn.trips.length; i++) {
		const trip = pseudoTurn.trips[i],
			nextTrip = pseudoTurn.trips[i + 1],
			running = time >= trip.startTime && time <= trip.endTime,
			waiting = nextTrip && time > trip.endTime && time < nextTrip.startTime;
		if (!running && !waiting) continue;
		const distance = simulationTripDistanceAtTime(trip, running ? time : trip.endTime),
			coordinate = distance === null ? null : simulationCoordinateAtDistance(trip.path, distance);
		return coordinate ? { status: running ? "running" : "waiting", coordinate, distance, trip, nextTrip } : null;
	}
	return null;
};
const simulationPseudoTurnBounds = (pseudoTurn) => [pseudoTurn.trips[0].startTime, pseudoTurn.trips.at(-1).endTime];
const simulationNumbering = {omitted: []};
const simulationSequenceOrder = (pseudoTurns) => {
	const blocks = pseudoTurns.map((pseudoTurn) => {
		const sequences = pseudoTurn.trips.map(simulationTripSequence);
		if (!sequences.length || sequences.some((sequence) => !sequence || !Number.isSafeInteger(sequence.value))) return null;
		return {pseudoTurn, key: sequences[0].key, min: Math.min(...sequences.map((sequence) => sequence.value)), valid: sequences.every((sequence) => sequence.key === sequences[0].key)};
	});
	if (!blocks.length || blocks.some((block) => !block || !block.valid || block.key !== blocks[0]?.key) || new Set(blocks.map((block) => block.min)).size !== blocks.length) return null;
	return blocks.sort((a, b) => a.min - b.min).map((block) => block.pseudoTurn);
};
const simulationSequenceLabels = (ordered, omitted) => {
	if (!ordered) return null;
	const excluded = new Set(omitted), total = ordered.length + excluded.size;
	if (omitted.some((value) => !Number.isInteger(value) || value < 1 || value > total)) return null;
	const labels = Array.from({length: total}, (_, index) => index + 1).filter((value) => !excluded.has(value)).map(String).sort();
	return new Map(ordered.map((pseudoTurn, index) => [pseudoTurn.id, labels[index].padStart(2, "0")]));
};
const applySimulationNumbering = () => {
	const turns = model.pseudoTurns,
		ordered = simulationSequenceOrder(turns),
		labels = simulationSequenceLabels(ordered, simulationNumbering.omitted),
		activeLabels = labels || simulationSequenceLabels(ordered, []),
		omitted = $("simulation-numbering-omitted"),
		message = $("simulation-numbering-message");
	for (const turn of turns) turn.label = activeLabels?.get(turn.id) || `?${String(turn.id).padStart(2, "0")}`;
	if (omitted) {
		omitted.disabled = !ordered;
		omitted.setAttribute("aria-invalid", String(!!ordered && !labels));
	}
	if (message) message.textContent = !turns.length ? "Sense pseudotorns." : !ordered ? "Seqüència GTFS no comparable; els identificadors amb ? són provisionals." : !labels ? "Introdueix números absents vàlids; es mostra la numeració GTFS sense omissions." : "Numeració per seqüència GTFS. No són torns oficials.";
	simulationDiagnosticMinute = null;
};
const ensureSimulationNumbering = (details) => {
	const control = el("div", "simulation-numbering"),
		gapLabel = el("label", "", "Números de pseudotorn absents"),
		omitted = el("input"),
		message = el("span", "simulation-numbering-message");
	omitted.id = "simulation-numbering-omitted";
	gapLabel.htmlFor = omitted.id;
	omitted.type = "text";
	omitted.placeholder = "Ex.: 17, 24";
	omitted.maxLength = 100;
	omitted.disabled = true;
	omitted.setAttribute("aria-describedby", "simulation-numbering-message");
	message.id = "simulation-numbering-message";
	message.setAttribute("aria-live", "polite");
	control.append(gapLabel, omitted, message);
	details.before(control);
	omitted.addEventListener("input", () => {
		const value = omitted.value.trim();
		simulationNumbering.omitted = !value ? [] : /^[0-9]+(?:\s*,\s*[0-9]+)*$/.test(value) ? [...new Set(value.split(",").map(Number))] : [NaN];
		applySimulationNumbering();
		closePopup();
		renderSimulationVehicles();
		renderSimulationDiagnostics(true);
	});
	applySimulationNumbering();
};
let simulationDiagnosticMinute = null;
const ensureSimulationDiagnostics = () => {
	let details = $("simulation-diagnostics");
	if (details) return details;
	const legend = document.querySelector(".simulation-legend");
	if (!legend) return null;
	details = el("details", "simulation-diagnostics");
	details.id = "simulation-diagnostics";
	const summary = el("summary", "simulation-diagnostics-toggle"),
		count = el("span", "simulation-diagnostics-summary", "—"),
		list = el("div", "simulation-diagnostics-list");
	count.id = "simulation-diagnostics-summary";
	list.id = "simulation-diagnostics-list";
	summary.append(el("span", "", "Diagnòstic de pseudotorns"), count);
	details.append(summary, list);
	legend.before(details);
	ensureSimulationNumbering(details);
	details.addEventListener("toggle", () => {
		if (!details.open) return;
		simulationDiagnosticMinute = null;
		renderSimulationDiagnostics(true);
	});
	return details;
};
const simulationDiagnosticState = (pseudoTurn, time) => {
	const active = simulationPseudoTurnStateAtTime(pseudoTurn, time),
		[start, end] = simulationPseudoTurnBounds(pseudoTurn);
	if (active?.status === "running") return ["running", "En servei"];
	if (active?.status === "waiting") return ["waiting", "En espera"];
	if (time < start) return ["future", "Encara no iniciat"];
	if (time > end) return ["past", "Finalitzat"];
	return ["unknown", "Sense posició"];
};
const renderSimulationDiagnostics = (force = false) => {
	const details = ensureSimulationDiagnostics(),
		count = $("simulation-diagnostics-summary");
	if (!details || !count) return;
	count.textContent = `${model.pseudoTurns.length} del dia`;
	if (!details.open) return;
	const minute = Math.floor(model.time / 60);
	if (!force && minute === simulationDiagnosticMinute) return;
	simulationDiagnosticMinute = minute;
	const list = $("simulation-diagnostics-list");
	if (!list) return;
	const duration = Math.max(1, model.max - model.min),
		percent = (time) => Math.max(0, Math.min(100, (time - model.min) / duration * 100)),
		axis = el("div", "simulation-diagnostic-axis"),
		axisLabels = el("div", "simulation-diagnostic-axis-labels");
	axisLabels.append(el("span", "", formatSimulationTime(model.min)), el("span", "", formatSimulationTime(model.max)));
	axis.append(axisLabels);
	const rows = [...model.pseudoTurns]
		.sort((a, b) => Number(a.label) - Number(b.label) || a.id - b.id)
		.map((pseudoTurn) => {
			const [start, end] = simulationPseudoTurnBounds(pseudoTurn),
				[state, stateText] = simulationDiagnosticState(pseudoTurn, model.time),
				row = el("div", "simulation-diagnostic-row"),
				number = el("strong", "simulation-diagnostic-number", pseudoTurn.label),
				times = el("span", "simulation-diagnostic-times", `${formatSimulationTime(start)}–${formatSimulationTime(end)}`),
				status = el("span", `simulation-diagnostic-state simulation-diagnostic-state-${state}`, stateText),
				trips = el("span", "simulation-diagnostic-trips", `${pseudoTurn.trips.length} exp.`),
				timeline = el("span", "simulation-diagnostic-timeline"),
				bar = el("span", "simulation-diagnostic-bar");
			bar.style.left = `${percent(start)}%`;
			bar.style.width = `${Math.max(0, percent(end) - percent(start))}%`;
			timeline.setAttribute("aria-hidden", "true");
			timeline.append(bar);
			row.dataset.state = state;
			const sequences = pseudoTurn.trips.map(simulationTripSequence),
				minSequence = sequences.every((sequence) => sequence && Number.isSafeInteger(sequence.value)) ? Math.min(...sequences.map((sequence) => sequence.value)) : "—",
				reviews = pseudoTurn.reviewGaps.length,
				reviewText = reviews ? ` · ${reviews} ${reviews === 1 ? "enllaç a revisar" : "enllaços a revisar"} (màx. ${Math.round(Math.max(...pseudoTurn.reviewGaps) / 60)} min)` : "",
				identifiers = el("span", "simulation-diagnostic-identifiers", `trip_id: ${pseudoTurn.trips[0].id} → ${pseudoTurn.trips.at(-1).id} · Seq. mín.: ${minSequence}${reviewText}`);
			row.append(number, times, status, timeline, trips, identifiers);
			return row;
		});
	list.replaceChildren(...(rows.length ? [axis, ...rows] : []));
};
const clearSimulationDiagnostics = () => {
	simulationDiagnosticMinute = null;
	const count = $("simulation-diagnostics-summary"),
		list = $("simulation-diagnostics-list");
	if (count) count.textContent = "0 del dia";
	list?.replaceChildren();
};
const renderSimulationVehicles = () => {
	const simulation = model,
		source = simulation.layer?.getSource();
	if (!source || !simulation.route || !simulation.open) return;
	const active = new Set();
	let running = 0,
		waiting = 0;
	for (const pseudoTurn of simulation.pseudoTurns) {
		const pseudoTurnState = simulationPseudoTurnStateAtTime(pseudoTurn, simulation.time);
		if (!pseudoTurnState) continue;
		const relevant = pseudoTurnState.status === "waiting"
			? shapeVisible(pseudoTurnState.trip.shape) || shapeVisible(pseudoTurnState.nextTrip.shape)
			: shapeVisible(pseudoTurnState.trip.shape);
		if (!relevant) continue;
		let feature = simulation.features.get(pseudoTurn.id);
		if (!feature) {
			feature = new ol.Feature({ geometry: new ol.geom.Point(pseudoTurnState.coordinate), type: "simulation-bus" });
			simulation.features.set(pseudoTurn.id, feature);
			source.addFeature(feature);
		} else feature.getGeometry().setCoordinates(pseudoTurnState.coordinate);
		feature.setProperties({
			line: simulation.route.shortName,
			pseudoTurnLabel: pseudoTurn.label,
			pseudoTurn,
			status: pseudoTurnState.status,
			trip: pseudoTurnState.trip,
			nextTrip: pseudoTurnState.nextTrip || null
		});
		active.add(pseudoTurn.id);
		if (pseudoTurnState.status === "waiting") waiting++;
		else running++;
	}
	for (const [pseudoTurnId, feature] of simulation.features)
		if (!active.has(pseudoTurnId)) {
			source.removeFeature(feature);
			simulation.features.delete(pseudoTurnId);
		}
	$("simulation-time").textContent = formatSimulationTime(simulation.time);
	$("simulation-count").textContent = waiting ? `${running} en servei · ${waiting} en espera` : `${running} ${running === 1 ? "autobús" : "autobusos"} en servei`;
	$("simulation-range").value = String(Math.round(simulation.time));
	renderSimulationDiagnostics();
};
const setSimulationTime = (value) => {
	const simulation = model;
	if (!simulation.trips.length) return;
	simulation.time = Math.max(simulation.min, Math.min(simulation.max, Number(value) || simulation.min));
	renderSimulationVehicles();
};
const setSimulationSpeed = (speed) => {
	model.speed = speed;
	for (const button of document.querySelectorAll("[data-simulation-speed]")) {
		const selected = Number(button.dataset.simulationSpeed) === speed;
		button.setAttribute("aria-pressed", String(selected));
	}
};
const setSimulationPlaying = (playing) => {
	const simulation = model,
		button = $("simulation-play");
	if (simulation.frame) cancelAnimationFrame(simulation.frame);
	simulation.frame = 0;
	simulation.playing = !!playing && simulation.open && simulation.trips.length > 0;
	button.textContent = simulation.playing ? "⏸" : "▶";
	button.setAttribute("aria-label", simulation.playing ? "Pausa" : "Reprodueix");
	if (!simulation.playing) return;
	if (simulation.time >= simulation.max) setSimulationTime(simulation.min);
	simulation.lastFrame = performance.now();
	const tick = (now) => {
		if (!simulation.playing) return;
		const elapsed = Math.min(0.25, Math.max(0, (now - simulation.lastFrame) / 1000));
		simulation.lastFrame = now;
		setSimulationTime(simulation.time + elapsed * simulation.speed);
		if (simulation.time >= simulation.max) {
			setSimulationPlaying(false);
			return;
		}
		simulation.frame = requestAnimationFrame(tick);
	};
	simulation.frame = requestAnimationFrame(tick);
};
const setupSimulation = (route, requestedDate = "") => {
	setSimulationPlaying(false);
	const now = requestedDate ? barcelonaNow() : null,
		target = requestedDate ? { date: preferredSimulationDate(route, requestedDate), time: requestedDate === now.date ? now.seconds : null } : currentSimulationTarget(route),
		simulation = model,
		range = $("simulation-range"),
		play = $("simulation-play"),
		shapeById = new Map(route.shapes.map((shape) => [shape.id, shape])),
		selectedDate = target.date;
	simulation.layer?.getSource().clear();
	simulation.features.clear();
	simulation.route = route;
	simulation.date = selectedDate;
	populateSimulationDates(route, selectedDate);
	simulation.trips = (route.simulationTrips || [])
		.filter((trip) => trip.serviceDates?.has(selectedDate))
		.map((trip) => prepareSimulationTrip(trip, shapeById.get(trip.shapeId)))
		.filter(Boolean);
	simulation.pseudoTurns = buildSimulationPseudoTurns(simulation.trips);
	simulationNumbering.omitted = [];
	const omitted = $("simulation-numbering-omitted");
	if (omitted) omitted.value = "";
	applySimulationNumbering();
	simulation.prepared = true;
	if (!simulation.trips.length) {
		$("simulation-date").textContent = selectedDate ? `Servei programat · ${formatDateKey(selectedDate)}` : "Servei programat";
		play.disabled = true;
		range.disabled = true;
		$("simulation-time").textContent = "—";
		$("simulation-count").textContent = "Sense servei programat per a aquesta data";
		$("simulation-start").textContent = "—";
		$("simulation-end").textContent = "—";
		for (const button of document.querySelectorAll("[data-simulation-speed]")) button.disabled = true;
		clearSimulationDiagnostics();
		return;
	}
	const pseudoTurnText = `${simulation.pseudoTurns.length} ${simulation.pseudoTurns.length === 1 ? "pseudotorn estimat" : "pseudotorns estimats"}`;
	$("simulation-date").textContent = `Servei programat · ${pseudoTurnText}`;
	simulation.min = Math.min(...simulation.trips.map((trip) => trip.startTime));
	simulation.max = Math.max(...simulation.trips.map((trip) => trip.endTime));
	simulation.time = finite(target.time) ? Math.max(simulation.min, Math.min(simulation.max, target.time)) : simulation.min;
	play.disabled = false;
	range.disabled = false;
	range.min = String(Math.floor(simulation.min));
	range.max = String(Math.ceil(simulation.max));
	range.step = "1";
	$("simulation-start").textContent = formatSimulationTime(simulation.min);
	$("simulation-end").textContent = formatSimulationTime(simulation.max);
	for (const button of document.querySelectorAll("[data-simulation-speed]")) button.disabled = false;
	setSimulationSpeed(simulation.speed);
	simulationDiagnosticMinute = null;
	renderSimulationVehicles();
};
const createLayer = () => {
	if (!model.layer) model.layer = new ol.layer.Vector({source:new ol.source.Vector(),style:makeSimulationStyle(),visible:false,zIndex:180});
	return model.layer;
};
const clearFeatures = () => {
	model.layer?.getSource().clear();
	model.features.clear();
};
const setOpen = (open) => {
	const panel = $("simulation-panel"), content = $("simulation-content"), toggle = $("simulation-toggle"), label = $("simulation-toggle-label");
	model.open = !!open && !!model.route;
	panel?.classList.toggle("is-open", model.open);
	if (content) content.hidden = !model.open;
	if (toggle) toggle.setAttribute("aria-expanded", String(model.open));
	if (label) label.textContent = model.open ? "Ocultar" : "Mostrar";
	model.layer?.setVisible(model.open);
	if (!model.open) {
		setSimulationPlaying(false);
		clearFeatures();
		closePopup();
		return;
	}
	if (!model.prepared) setupSimulation(model.route);
	else renderSimulationVehicles();
};
const selectRoute = (route) => {
	setSimulationPlaying(false);
	model.route = route;
	model.date = "";
	model.trips = [];
	model.pseudoTurns = [];
	simulationNumbering.omitted = [];
	const omitted = $("simulation-numbering-omitted");
	if (omitted) omitted.value = "";
	applySimulationNumbering();
	model.time = 0;
	model.min = 0;
	model.max = 0;
	model.prepared = false;
	clearFeatures();
	const panel = $("simulation-panel");
	if (panel) panel.hidden = false;
	setOpen(false);
};
const refresh = () => {
	if (model.open) renderSimulationVehicles();
};
const getLayer = () => model.layer;
const popupContent = (feature) => simulationBusPopupContent(feature);
const init = (options = {}) => {
	if (typeof options.isShapeVisible === "function") shapeVisible = options.isShapeVisible;
	if (typeof options.closePopup === "function") closePopup = options.closePopup;
	ensureSimulationDiagnostics();
	$("simulation-toggle")?.addEventListener("click", () => setOpen(!model.open));
	$("simulation-play")?.addEventListener("click", () => setSimulationPlaying(!model.playing));
	$("simulation-service-date")?.addEventListener("change", (event) => {
		if (model.route && model.open) setupSimulation(model.route, event.target.value);
	});
	$("simulation-service-date")?.addEventListener("pointerdown", (event) => {
		const now = barcelonaNow();
		if (model.route && model.open && model.date === now.date && event.currentTarget.value === now.date) {
			setSimulationPlaying(false);
			setSimulationTime(now.seconds);
		}
	});
	$("simulation-range")?.addEventListener("input", (event) => {
		model.lastFrame = performance.now();
		setSimulationTime(Number(event.target.value));
	});
	for (const button of document.querySelectorAll("[data-simulation-speed]")) button.addEventListener("click", () => {
		setSimulationSpeed(Number(button.dataset.simulationSpeed));
		model.lastFrame = performance.now();
	});
};
return {init,createLayer,getLayer,popupContent,selectRoute,refresh};
})();
