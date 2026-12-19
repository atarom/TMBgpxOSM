const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { gzipSync } = require('node:zlib');
const schema = 2;
const madridDate = () => {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${values.year}${values.month}${values.day}`;
};
const dayOffset = (key, offset) => {
    const date = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8)) + offset, 12));
    return date.toISOString().slice(0, 10).replaceAll('-', '');
};
const hashValid = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const serialize = (data) => JSON.stringify(data, (_, value) => Object.prototype.toString.call(value) === '[object Set]' ? [...value] : value);
const writeGzip = (filename, data) => {
    const buffer = gzipSync(serialize(data), { level: 6 });
    fs.writeFileSync(filename, buffer);
    console.log(`${filename}: ${(buffer.length / 1048576).toFixed(2)} MiB`);
};
const zipReader = (directory) => ({
    file(name) {
        const filename = path.join(directory, name);
        if (!fs.existsSync(filename)) return null;
        return {
            internalStream(encoding) {
                if (encoding !== 'string') throw Error(`Format no admès: ${encoding}`);
                const stream = fs.createReadStream(filename, { encoding: 'utf8' });
                stream.pause();
                return stream;
            }
        };
    }
});
const loadForDate = async (source, directory, version, date) => {
    const fixedTime = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)), 12);
    class ServiceDate extends Date {
        constructor(...args) { super(...(args.length ? args : [fixedTime])); }
        static now() { return fixedTime; }
    }
    const window = { TmbGtfsVersion: version };
    const context = vm.createContext({ window, Date: ServiceDate, fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }), JSZip: { loadAsync: async () => zipReader(directory) } });
    vm.runInContext(source, context, { filename: 'gtfs.js' });
    const data = await window.TmbGtfs.load('gtfs.zip', (title, detail) => console.log(`${date}: ${title} · ${detail}`));
    if (!Array.isArray(data.routes) || !data.routes.length || data.routes.some((route) => !route.id || !Array.isArray(route.shapes) || !route.shapes.length || !Array.isArray(route.simulationTrips) || route.simulationDate !== date)) throw Error(`Dades GTFS processades no vàlides per a ${date}`);
    return data;
};
const build = async (directory, site, version, buildId, date = madridDate()) => {
    if (!hashValid(version) || !hashValid(buildId) || !/^\d{8}$/.test(date)) throw Error('Versió o data no vàlida');
    const source = fs.readFileSync(path.resolve(__dirname, '../../gtfs.js'), 'utf8');
    const dates = [date, dayOffset(date, 1), dayOffset(date, 2)];
    const root = path.join(site, 'gtfs-prepared', buildId);
    const simulationRoot = path.join(root, 'simulation');
    fs.mkdirSync(simulationRoot, { recursive: true });
    const routeFiles = new Map();
    for (const [dayIndex, serviceDate] of dates.entries()) {
        const data = await loadForDate(source, directory, version, serviceDate);
        for (const [index, route] of data.routes.entries()) {
            const simulationTrips = route.simulationTrips;
            if (dayIndex === 0) {
                if (routeFiles.has(route.id)) throw Error(`Línia duplicada: ${route.id}`);
                const file = String(index);
                routeFiles.set(route.id, file);
                const serviceDates = Object.create(null);
                const trips = simulationTrips.map(({ serviceDates: tripDates, ...trip }) => {
                    if (!Object.hasOwn(serviceDates, trip.serviceId)) serviceDates[trip.serviceId] = [...tripDates].sort();
                    return trip;
                });
                writeGzip(path.join(simulationRoot, `${file}.json.gz`), { schema, build: buildId, routeId: route.id, serviceDates, trips });
            }
            const file = routeFiles.get(route.id);
            if (file === undefined) throw Error(`Línia no prevista: ${route.id}`);
            route.simulationFile = file;
            delete route.simulationTrips;
        }
        if (routeFiles.size !== data.routes.length) throw Error(`Nombre de línies inconsistent per a ${serviceDate}`);
        writeGzip(path.join(root, `${serviceDate}.json.gz`), { schema, build: buildId, date: serviceDate, data });
    }
    fs.writeFileSync(path.join(site, 'gtfs-prepared.json'), JSON.stringify({ schema, version, build: buildId, dates }));
};
const covers = (file, version, buildId) => {
    try {
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        const today = madridDate();
        return manifest.schema === schema && manifest.version === version && manifest.build === buildId && Array.isArray(manifest.dates) && manifest.dates.includes(today) && manifest.dates.includes(dayOffset(today, 1));
    } catch { return false; }
};
if (process.argv[2] === '--covers') process.exitCode = covers(...process.argv.slice(3)) ? 0 : 1;
else build(...process.argv.slice(2)).catch((error) => { console.error(error); process.exitCode = 1; });
