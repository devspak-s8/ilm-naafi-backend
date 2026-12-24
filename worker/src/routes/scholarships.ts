import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { error, ok } from "../lib/response";

export const scholarshipRoutes = new Hono<AppEnv>();

const COLS =
	"id, slug, title, provider, provider_type, host_country, host_institution, study_levels, " +
	"funding_summary, description, eligibility_summary, eligible_nationalities, deadline_date, " +
	"deadline_text, status, official_url, source_name, source_url, verified_at, language, " +
	"is_featured, is_active, created_at, updated_at";

type ScholarshipRow = {
	id: number;
	slug: string;
	title: string;
	provider: string;
	provider_type: string;
	host_country: string;
	host_institution: string | null;
	study_levels: string;
	funding_summary: string;
	description: string;
	eligibility_summary: string;
	eligible_nationalities: string | null;
	deadline_date: string | null;
	deadline_text: string | null;
	status: "open" | "upcoming" | "rolling" | "closed";
	official_url: string;
	source_name: string;
	source_url: string;
	verified_at: string;
	language: string | null;
	is_featured: number;
	is_active: number;
	created_at: string;
	updated_at: string;
};

const STATUS_SQL = `CASE
	WHEN status = 'open' AND deadline_date IS NOT NULL AND deadline_date < date('now') THEN 'closed'
	ELSE status
END`;

const VALID_LEVELS = new Set(["bachelor", "master", "phd", "postdoc"]);
const VALID_STATUSES = new Set(["open", "upcoming", "rolling", "closed"]);

function todayUTC(): string {
	return new Date().toISOString().slice(0, 10);
}

function daysLeft(date: string | null): number | null {
	if (!date) return null;
	const deadline = Date.parse(`${date}T00:00:00Z`);
	const today = Date.parse(`${todayUTC()}T00:00:00Z`);
	if (!Number.isFinite(deadline) || !Number.isFinite(today)) return null;
	return Math.round((deadline - today) / 86_400_000);
}

function effectiveStatus(row: ScholarshipRow): ScholarshipRow["status"] {
	if (row.status === "open" && row.deadline_date && row.deadline_date < todayUTC()) {
		return "closed";
	}
	return row.status;
}

function shape(row: ScholarshipRow) {
	return {
		id: row.id,
		slug: row.slug,
		title: row.title,
		provider: row.provider,
		provider_type: row.provider_type,
		host_country: row.host_country,
		host_institution: row.host_institution,
		study_levels: row.study_levels.split(",").map((level) => level.trim()).filter(Boolean),
		funding_summary: row.funding_summary,
		description: row.description,
		eligibility_summary: row.eligibility_summary,
		eligible_nationalities: row.eligible_nationalities,
		deadline_date: row.deadline_date,
		deadline_text: row.deadline_text,
		status: effectiveStatus(row),
		days_left: daysLeft(row.deadline_date),
		official_url: row.official_url,
		source_name: row.source_name,
		source_url: row.source_url,
		verified_at: row.verified_at,
		language: row.language,
		is_featured: row.is_featured === 1,
	};
}

// GET /scholarships?search=&country=&level=&status=&featured=&page=&limit=
scholarshipRoutes.get("/", async (c) => {
	const search = (c.req.query("search") ?? "").trim();
	const country = (c.req.query("country") ?? "").trim();
	const level = (c.req.query("level") ?? "").trim().toLowerCase();
	const status = (c.req.query("status") ?? "").trim().toLowerCase();
	const featured = c.req.query("featured") === "1" || c.req.query("featured") === "true";
	const includeClosed = c.req.query("include_closed") === "1" || c.req.query("include_closed") === "true";

	let limit = parseInt(c.req.query("limit") ?? "20", 10);
	if (!Number.isFinite(limit) || limit <= 0) limit = 20;
	limit = Math.min(limit, 100);

	let page = parseInt(c.req.query("page") ?? "1", 10);
	if (!Number.isFinite(page) || page <= 0) page = 1;
	const offset = (page - 1) * limit;

	const where: string[] = ["is_active = 1"];
	const binds: (string | number)[] = [];

	if (search) {
		where.push("(title LIKE ? OR provider LIKE ? OR description LIKE ? OR host_country LIKE ?)");
		const like = `%${search}%`;
		binds.push(like, like, like, like);
	}
	if (country) {
		where.push("host_country = ? COLLATE NOCASE");
		binds.push(country);
	}
	if (level) {
		if (!VALID_LEVELS.has(level)) {
			return error(c, 400, "INVALID_FILTER", "level must be bachelor, master, phd or postdoc");
		}
		where.push("(',' || study_levels || ',') LIKE ?");
		binds.push(`%,${level},%`);
	}
	if (status) {
		if (!VALID_STATUSES.has(status)) {
			return error(c, 400, "INVALID_FILTER", "Invalid status filter");
		}
		where.push(`${STATUS_SQL} = ?`);
		binds.push(status);
	} else if (!includeClosed) {
		where.push(`${STATUS_SQL} != 'closed'`);
	}
	if (featured) where.push("is_featured = 1");

	const whereSql = where.join(" AND ");

	const totalRow = (await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM scholarships WHERE ${whereSql}`)
		.bind(...binds)
		.first()) as { total: number } | null;
	const total = Number(totalRow?.total ?? 0);

	const rows = (await c.env.DB.prepare(
		`SELECT ${COLS} FROM scholarships
		 WHERE ${whereSql}
		 ORDER BY
		   CASE ${STATUS_SQL} WHEN 'open' THEN 0 WHEN 'upcoming' THEN 1 WHEN 'rolling' THEN 2 ELSE 3 END,
		   CASE WHEN deadline_date IS NULL THEN 1 ELSE 0 END,
		   deadline_date ASC,
		   is_featured DESC,
		   title ASC
		 LIMIT ? OFFSET ?`,
	)
		.bind(...binds, limit, offset)
		.all()) as unknown as { results: ScholarshipRow[] };

	return ok(c, {
		items: (rows.results ?? []).map(shape),
		total,
		page,
		limit,
	});
});

// GET /scholarships/meta
scholarshipRoutes.get("/meta", async (c) => {
	const countries = (await c.env.DB.prepare(
		"SELECT DISTINCT host_country FROM scholarships WHERE is_active = 1 ORDER BY host_country ASC",
	).all()) as unknown as { results: { host_country: string }[] };
	return ok(c, {
		countries: (countries.results ?? []).map((r) => r.host_country),
		levels: ["bachelor", "master", "phd", "postdoc"],
		statuses: ["open", "upcoming", "rolling", "closed"],
	});
});

// GET /scholarships/:slug
scholarshipRoutes.get("/:slug", async (c) => {
	const slug = c.req.param("slug");
	const row = (await c.env.DB.prepare(
		`SELECT ${COLS} FROM scholarships WHERE is_active = 1 AND slug = ?`,
	)
		.bind(slug)
		.first()) as ScholarshipRow | null;
	if (!row) return error(c, 404, "NOT_FOUND", "Scholarship not found");
	return ok(c, shape(row));
});
