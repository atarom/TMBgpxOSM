(() => {
	const schema = 2, name = "tmb-gtfs-processed-v1", storeName = "datasets", originalLoad = window.TmbGtfs.load;
	const todayKey = () => {
		const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
		const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
		return `${values.year}${values.month}${values.day}`;
	};
	const hashValid = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
	const request = async (url, read, timeout = 8000, cache = "no-store") => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeout);
		try {
			const response = await fetch(url, { cache, signal: controller.signal });
			if (!response.ok) throw Error(`HTTP ${response.status}`);
			return await read(response);
		} finally { clearTimeout(timer); }
	};
	const manifestValid = (value) => value?.schema === schema && hashValid(value.version) && hashValid(value.build) && Array.isArray(value.dates) && value.dates.every((date) => /^\d{8}$/.test(date));
	const manifestFromServer = async () => {
		try {
			const value = await request("./gtfs-prepared.json", (response) => response.json());
			return manifestValid(value) ? value : null;
		} catch { return null; }
	};
	const versionFromServer = async () => {
		try {
			const version = (await request("./gtfs-version.txt", (response) => response.text())).trim();
			return hashValid(version) ? version : "";
		} catch { return ""; }
	};
	const compressedJson = (url) => request(url, async (response) => {
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes[0] !== 31 || bytes[1] !== 139) return JSON.parse(new TextDecoder().decode(bytes));
		if (typeof DecompressionStream !== "function") throw Error("Descompressió no disponible");
		const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
		return new Response(stream).json();
	}, 60000, "default");
	let dbPromise = null;
	const database = () => {
		if (!window.indexedDB) return Promise.reject(Error("IndexedDB no disponible"));
		if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
			const request = indexedDB.open(name, 1);
			request.onupgradeneeded = () => request.result.createObjectStore(storeName);
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => { db.close(); dbPromise = null; };
				resolve(db);
			};
			request.onerror = () => reject(request.error || Error("No es pot obrir IndexedDB"));
			request.onblocked = () => reject(Error("IndexedDB bloquejat"));
		}).catch((error) => { dbPromise = null; throw error; });
		return dbPromise;
	};
	const read = async (key) => {
		try {
			const db = await database();
			return await new Promise((resolve, reject) => {
				const transaction = db.transaction(storeName, "readonly");
				const request = transaction.objectStore(storeName).get(key);
				request.onsuccess = () => resolve(request.result || null);
				request.onerror = () => reject(request.error);
				transaction.onabort = () => reject(transaction.error);
			});
		} catch { return null; }
	};
	const write = async (key, value) => {
		try {
			const db = await database();
			await new Promise((resolve, reject) => {
				const transaction = db.transaction(storeName, "readwrite");
				transaction.objectStore(storeName).put(value, key);
				transaction.oncomplete = () => resolve();
				transaction.onabort = () => reject(transaction.error);
				transaction.onerror = () => reject(transaction.error);
			});
		} catch {}
	};
	const routesValid = (data) => Array.isArray(data?.routes) && data.routes.length > 0 && data.routes.every((route) => typeof route.id === "string" && Array.isArray(route.shapes) && route.shapes.length > 0);
	const preparedValid = (entry, manifest, date) => entry?.schema === schema && hashValid(entry.version) && hashValid(entry.build) && entry.date === date && (!manifest || (entry.version === manifest.version && entry.build === manifest.build)) && entry.data?.version === entry.version && routesValid(entry.data) && entry.data.routes.every((route) => /^\d+$/.test(route.simulationFile) && Array.isArray(route.simulationDates) && route.simulationDate === date);
	const originalValid = (entry, version, date) => entry?.schema === 1 && entry.date === date && entry.version && (!version || entry.version === version) && routesValid(entry.data) && entry.data.routes.every((route) => Array.isArray(route.simulationTrips));
	const simulationValid = (entry, build, routeId) => entry?.schema === schema && entry.build === build && entry.routeId === routeId && entry.serviceDates && typeof entry.serviceDates === "object" && Array.isArray(entry.trips) && entry.trips.every((trip) => trip.routeId === routeId && Array.isArray(trip.anchors) && Object.hasOwn(entry.serviceDates, trip.serviceId) && Array.isArray(entry.serviceDates[trip.serviceId]));
	const restoreSimulation = (entry) => {
		const dates = new Map(Object.entries(entry.serviceDates).map(([id, values]) => [id, new Set(values)]));
		return entry.trips.map((trip) => ({ ...trip, serviceDates: dates.get(trip.serviceId), anchors: trip.anchors.map((anchor) => ({ ...anchor, arrival: anchor.arrival ?? NaN, departure: anchor.departure ?? NaN, sequence: anchor.sequence ?? NaN })) }));
	};
	const loadSimulation = async (route) => {
		const build = route.simulationBuild, key = `simulation:${route.id}`;
		let entry = await read(key);
		if (!simulationValid(entry, build, route.id)) {
			entry = await compressedJson(`./gtfs-prepared/${build}/simulation/${route.simulationFile}.json.gz`);
			if (!simulationValid(entry, build, route.id)) throw Error("Dades de simulació no vàlides");
			void write(key, entry);
		}
		route.simulationTrips = restoreSimulation(entry);
	};
	let simulationInstalled = false;
	const installSimulationLoader = () => {
		if (simulationInstalled || !window.TmbSimulation) return;
		const button = document.getElementById("simulation-toggle"), label = document.getElementById("simulation-toggle-label");
		if (!button || !label) return;
		simulationInstalled = true;
		const select = window.TmbSimulation.selectRoute;
		let selected = null, selection = 0;
		window.TmbSimulation.selectRoute = (route) => {
			selected = route;
			selection++;
			button.disabled = false;
			button.removeAttribute("title");
			return select(route);
		};
		button.addEventListener("click", async (event) => {
			const route = selected, current = selection;
			if (!route || route.simulationFile === undefined || Array.isArray(route.simulationTrips)) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			button.disabled = true;
			label.textContent = "Carregant…";
			button.removeAttribute("title");
			try {
				await loadSimulation(route);
				if (current !== selection) return;
				button.disabled = false;
				button.click();
			} catch {
				if (current !== selection) return;
				label.textContent = "Torna-ho a provar";
				button.title = "No s’ha pogut carregar la simulació. Torna-ho a provar o recarrega l’aplicació.";
			} finally {
				if (current === selection) button.disabled = false;
			}
		}, true);
	};
	const usePrepared = (entry) => {
		window.TmbGtfsVersion = entry.version;
		for (const route of entry.data.routes) route.simulationBuild = entry.build;
		return entry.data;
	};
	window.TmbGtfs.load = async (url, progress = () => {}) => {
		installSimulationLoader();
		progress("Comprovant les dades GTFS", "Consultant la versió disponible…");
		const date = todayKey();
		const [manifest, cached] = await Promise.all([manifestFromServer(), read("prepared")]);
		if (preparedValid(cached, manifest, date)) {
			progress("Carregant dades preparades", "Recuperant les línies i els recorreguts d’IndexedDB…");
			return usePrepared(cached);
		}
		if (manifest?.dates.includes(date)) {
			try {
				progress("Carregant dades preparades", "Descarregant les línies i els recorreguts processats…");
				const payload = await compressedJson(`./gtfs-prepared/${manifest.build}/${date}.json.gz`);
				const entry = { ...payload, version: manifest.version };
				if (!preparedValid(entry, manifest, date)) throw Error("Dades preparades no vàlides");
				void write("prepared", entry);
				return usePrepared(entry);
			} catch {}
		}
		const version = manifest?.version || await versionFromServer();
		const original = await read("current");
		if (originalValid(original, version, date)) {
			window.TmbGtfsVersion = original.version;
			progress("Carregant dades preparades", "Recuperant les dades de reserva d’IndexedDB…");
			return original.data;
		}
		window.TmbGtfsVersion = "";
		const data = await originalLoad(url, progress);
		const resolvedVersion = window.TmbGtfsVersion || data.version || version;
		if (resolvedVersion && routesValid(data)) void write("current", { schema: 1, version: resolvedVersion, date, data });
		return data;
	};
})();
