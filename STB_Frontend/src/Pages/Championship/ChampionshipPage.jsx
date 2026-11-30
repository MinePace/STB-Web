import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { jwtDecode } from "jwt-decode";
import html2canvas from "html2canvas";
import "./ChampionshipPage.css";
import "@/Components/Links.css";
import RaceLoader from "@/Components/Loaders/RaceLoader";
import { useTranslation } from "react-i18next";
import { API_BASE } from "@/config";
import { discordStatusText } from "@/discordStatus";
import { teamColor, teamLogo } from "@/teams";

import usePageMeta from "@/usePageMeta";
// helper to safely extract driver/team name
const safeName = (entity) =>
  typeof entity === "object" ? entity?.name ?? "Unknown" : entity ?? "Unknown";

const isDNF = (dnf) => dnf === "Yes" || dnf === "DNF" || dnf === true;

function ChampionshipPage() {
  const { season, division } = useParams();
  usePageMeta(
    `Standings – Season ${season} Division ${division}`,
    `Driver and constructor standings of STB Racing League season ${season}, division ${division}.`
  );
  const [searchParams] = useSearchParams();
  const prefillDriver = searchParams.get("driver");
  const navigate = useNavigate();
  
  const { t } = useTranslation();

  // constructors mode
  const mode = searchParams.get("c") === "constructors" ? "constructors" : "drivers";

  const [races, setRaces] = useState([]);
  const [sortedDrivers, setSortedDrivers] = useState(null);
  const [constructors, setConstructors] = useState([]);
  const [fastestLapData, setFastestLapData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [showStandings, setShowStandings] = useState(false);

  const tableRef = useRef(null);

  const username = localStorage.getItem("name") || "";
  const isLoggedIn = localStorage.getItem("token") !== null;
  const [claimedDriver, setClaimedDriver] = useState(null);
  const [token, setToken] = useState("");
  const [shareStatus, setShareStatus] = useState("");

  let role = "user";
  if (token) {
    try {
      const decoded = jwtDecode(token);
      role = decoded.role;
    } catch (e) {
      console.log("JWT decode failed:", e);
    }
  }

  // fetch claimed driver
  useEffect(() => {
    if (!isLoggedIn || !username) return;
    fetch(`${API_BASE}/api/driver/user/${username}`)
      .then((r) => r.json())
      .then((d) => setClaimedDriver(d))
      .catch((err) => console.error("Error fetching claimed driver:", err));
  }, [isLoggedIn, username]);

  useEffect(() => {
    setToken(localStorage.getItem("token") || "");
  }, []);

  // MAIN fetch
  useEffect(() => {
    setLoading(true);
    setNotFound(false);

    fetch(`${API_BASE}/api/championship/${season}/${division}`)
      .then((res) => res.json())
      .then((raceData) => {
        if (!Array.isArray(raceData) || raceData.length === 0) {
          setNotFound(true);
          setLoading(false);
          return;
        }

        // Normalize supabase shape → keep what we need for overview + standings table
        const normalized = raceData.map((race) => ({
          id: race.Id,
          round: race.Round,
          sprint: race.Sprint,
          track: race.Tracks
            ? {
                id: race.Tracks.Id,
                country: race.Tracks.Country,
                countryCode: race.Tracks.CountryCode,
                name: race.Tracks.Name,
              }
            : null,
          date: race.Date ?? null,
          youtubeLink: race.YoutubeLink ?? null,

          raceResults: (race.RaceResults || []).map((res) => ({
            position: res.Position,
            points: Number(res.Points) || 0,
            dnf: res.DNF,
            qualifying: typeof res.Qualifying === "number" ? res.Qualifying : Number(res.Qualifying) || null,
            posChange: typeof res.Pos_Change === "number" ? res.Pos_Change : Number(res.Pos_Change) || 0,
            penalty: typeof res.Penalty === "number" ? res.Penalty : Number(res.Penalty) || 0,
            time: res.Time ?? null,

            driver: res.Drivers ? { name: res.Drivers.Name } : res.Driver,
            team: res.Teams ? { name: res.Teams.Name } : res.Team,
          })),
        }));

        setRaces(normalized);
        setSortedDrivers(transformData(normalized));
        setConstructors(computeConstructors(normalized));

        // fastest laps fetch
        fetch(`${API_BASE}/api/fastestlap/${season}/${division}`)
          .then((res) => res.json())
          .then((data) => {
            setFastestLapData(Array.isArray(data) ? data : []);
            setLoading(false);
          })
          .catch(() => {
            setFastestLapData([]);
            setLoading(false);
          });
      })
      .catch(() => {
        setNotFound(true);
        setLoading(false);
      });
  }, [season, division]);

  const toggleChampionshipMode = () => {
    if (mode === "constructors") {
      navigate(`/STB/Championship/${season}/${division}`);
    } else {
      navigate(`/STB/Championship/${season}/${division}?c=constructors`);
    }
  };

  // ---------------------------
  // Standings transformation (same logic, but return object instead of setState)
  // ---------------------------
  const transformData = (racesArr) => {
    const drivers = {};
    const raceNumbers = [];
    const racePositions = {};
    const groupedRaces = {};

    // Group sprint/main per round
    racesArr.forEach((race) => {
      const roundKey = String(race.round);
      if (!groupedRaces[roundKey]) groupedRaces[roundKey] = { mainRace: null, sprintRace: null };
      if (race.sprint === "Yes") groupedRaces[roundKey].sprintRace = race;
      else groupedRaces[roundKey].mainRace = race;
    });

    Object.keys(groupedRaces).forEach((roundKey) => raceNumbers.push(roundKey));

    const roundAgg = {};

    racesArr.forEach((race) => {
      const roundKey = String(race.round);
      if (!race.raceResults) return;

      if (!racePositions[roundKey]) racePositions[roundKey] = {};
      const mainRaceId = groupedRaces[roundKey]?.mainRace?.id;
      const isMainRace = race.id === mainRaceId;

      if (!roundAgg[roundKey]) roundAgg[roundKey] = {};

      race.raceResults.forEach((res) => {
        const driverName = safeName(res.driver);
        if (!drivers[driverName]) drivers[driverName] = { totalPoints: 0 };

        if (!roundAgg[roundKey][driverName]) {
          roundAgg[roundKey][driverName] = {
            points: 0,
            sprintPoints: 0,
            mainDNF: false,
          };
        }

        const agg = roundAgg[roundKey][driverName];

        // finishing positions for medal coloring
        if (isMainRace || (!mainRaceId && race.sprint === "Yes")) {
          racePositions[roundKey][driverName] = res.position;
        }

        const pts = res.points || 0;
        agg.points += pts;
        if (race.sprint === "Yes") agg.sprintPoints += pts;

        if (isMainRace && isDNF(res.dnf)) agg.mainDNF = true;

        drivers[driverName].totalPoints += pts;
      });
    });

    Object.entries(roundAgg).forEach(([roundKey, perDriver]) => {
      Object.entries(perDriver).forEach(([driverName, agg]) => {
        drivers[driverName][roundKey] = agg.mainDNF && agg.sprintPoints === 0 ? "DNF" : agg.points;
      });
    });

    const sorted = Object.entries(drivers)
      .map(([driverName, rec]) => ({
        driver: driverName,
        ...rec,
      }))
      .sort((a, b) => (b.totalPoints || 0) - (a.totalPoints || 0));

    return {
      drivers: sorted,
      raceNumbers,
      racePositions,
      groupedRaces,
    };
  };

  // Constructors
  const computeConstructors = (racesArr) => {
    const teams = {};
    racesArr.forEach((race) => {
      if (!race.raceResults) return;
      race.raceResults.forEach((res) => {
        const teamName = safeName(res.team);
        const pts = res.points || 0;
        if (!teams[teamName]) teams[teamName] = 0;
        teams[teamName] += pts;
      });
    });

    return Object.entries(teams)
      .map(([team, total]) => ({ team, total }))
      .sort((a, b) => b.total - a.total);
  };

  // ---------------------------
  // Overview helpers
  // ---------------------------
  const latestRaceWithResults = useMemo(() => {
    const candidates = [...races]
      .filter((r) => Array.isArray(r.raceResults) && r.raceResults.length > 0)
      .sort((a, b) => (b.round || 0) - (a.round || 0));
    return candidates[0] || null;
  }, [races]);

  const latestPodium = useMemo(() => {
    if (!latestRaceWithResults) return [];
    return [...latestRaceWithResults.raceResults]
      .filter((x) => typeof x.position === "number")
      .sort((a, b) => a.position - b.position)
      .slice(0, 3)
      .map((r) => ({
        position: r.position,
        driver: safeName(r.driver),
        team: safeName(r.team),
        points: r.points || 0,
      }));
  }, [latestRaceWithResults]);

  const overviewStats = useMemo(() => {
    // stats based on MAIN races only by default (you can change if you want)
    const mainRaces = races.filter((r) => r.sprint !== "Yes");

    const perDriver = new Map();

    const ensure = (name) => {
      if (!perDriver.has(name)) {
        perDriver.set(name, {
          wins: 0,
          podiums: 0,
          dnfs: 0,
          points: 0,
          penalty: 0,
          posGain: 0,
          qualySum: 0,
          qualyCount: 0,
        });
      }
      return perDriver.get(name);
    };

    for (const race of mainRaces) {
      for (const res of race.raceResults || []) {
        const name = safeName(res.driver);
        const d = ensure(name);

        d.points += res.points || 0;
        d.penalty += res.penalty || 0;
        d.posGain += res.posChange || 0;

        if (isDNF(res.dnf)) d.dnfs += 1;
        if (res.position === 1) d.wins += 1;
        if (res.position >= 1 && res.position <= 3) d.podiums += 1;

        if (res.qualifying && res.qualifying > 0) {
          d.qualySum += res.qualifying;
          d.qualyCount += 1;
        }
      }
    }

    const arr = Array.from(perDriver.entries()).map(([driver, s]) => ({
      driver,
      ...s,
      avgQualy: s.qualyCount > 0 ? s.qualySum / s.qualyCount : null,
    }));

    const pickMax = (key) => arr.reduce((best, cur) => (cur[key] > (best?.[key] ?? -Infinity) ? cur : best), null);
    const pickMinAvg = () =>
      arr
        .filter((x) => x.avgQualy !== null)
        .reduce((best, cur) => (cur.avgQualy < (best?.avgQualy ?? Infinity) ? cur : best), null);

    return {
      mostWins: pickMax("wins"),
      mostPodiums: pickMax("podiums"),
      mostDNFs: pickMax("dnfs"),
      mostPosGained: pickMax("posGain"),
      bestAvgQualy: pickMinAvg(),
    };
  }, [races]);

  // ---------------------------
  // Download table screenshot (same as you had, unchanged except text)
  // ---------------------------
  const downloadTableAsImage = async () => {
    const root = tableRef.current;
    if (!root) return;

    // The drivers table scrolls inside its box; the image must show all of it.
    const scroller = root.querySelector(".standings-scroll, .scrollable-wrapper");
    const fullW = Math.max(root.scrollWidth, scroller?.scrollWidth || 0, root.querySelector("table")?.scrollWidth || 0);
    const fullH = root.scrollHeight + (scroller ? scroller.scrollHeight - scroller.clientHeight : 0);
    const MAX_DIM = 16000;
    const scale = Math.min(2, MAX_DIM / Math.max(1, fullW), MAX_DIM / Math.max(1, fullH));

    const finalCanvas = await html2canvas(root, {
      scale,
      useCORS: true,
      backgroundColor: null,
      width: fullW,
      height: fullH,
      windowWidth: fullW,
      windowHeight: fullH,
      scrollX: 0,
      scrollY: 0,
      onclone: (doc) => {
        doc.body.style.background = "transparent";
        const clonedRoot = doc.querySelector("[data-championship-root]");
        if (clonedRoot) clonedRoot.style.width = `${fullW}px`;
        clonedRoot?.querySelectorAll("tbody tr").forEach((row, i) => {
          if (i >= 50) row.style.display = "none";
        });
        const css = doc.createElement("style");
        css.textContent = `
          [data-championship-root] .table-container { width: 100% !important; max-width: none !important; }
          .standings-scroll, .scrollable-wrapper { overflow: visible !important; max-height: none !important; }
          .standings-table th, .standings-table td { position: static !important; }
        `;
        doc.head.appendChild(css);
      },
    });

    const blob = await new Promise((resolve) => finalCanvas.toBlob(resolve, "image/png"));
    if (!blob) return;

    // Local download
    const localFileName =
      mode === "constructors" ? "championship-constructors.png" : "championship-drivers.png";

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = localFileName;
    a.click();
    URL.revokeObjectURL(url);

    // Admins: upload; the API stores the image and posts it to the tier's Discord channel.
    if (role !== "Admin") return;
    const latestRace = [...races]
      .filter((r) => Array.isArray(r.raceResults) && r.raceResults.length > 0)
      .sort((a, b) => (b.round || 0) - (a.round || 0))[0];

    const country = latestRace?.track?.country || "";
    const circuit = latestRace?.track?.name || "";

    const file = new File([blob], localFileName, { type: "image/png" });

    const formData = new FormData();
    formData.append("season", season);
    formData.append("tier", division);
    formData.append("mode", mode);
    formData.append("country", country);
    formData.append("circuit", circuit);
    formData.append("file", file);

    setShareStatus("Uploading…");
    try {
      const response = await fetch(`${API_BASE}/api/auth/upload-championship`, {
        method: "POST",
        body: formData,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      const json = await response.json();
      console.log("🏆 Championship upload complete:", json);
      setShareStatus(discordStatusText(json));
    } catch (err) {
      console.error("❌ Championship upload failed:", err);
      setShareStatus("❌ Upload failed");
    }
  };

  // ---------------------------
  // UI: loading / error
  // ---------------------------
  if (loading) return <RaceLoader season={season} division={division} />;
  if (notFound) return <div className="not-found">No races found for this championship.</div>;

  // ---------------------------
  // Overview top10
  // ---------------------------
  const top10 = (sortedDrivers?.drivers || []).slice(0, 10);

  return (
    <div className="championship-page">
      {/* Top bar */}
      <div className="championship-topbar">
        <div className="championship-title">
          <div className="championship-title-main">{t("championship.season")} {season} • {t("championship.division")} {division}</div>
          <div className="championship-title-sub">{t("championship.title")}</div>
        </div>

        <div className="championship-topbar-actions">
          <button onClick={toggleChampionshipMode} className="btn btn-secondary">
            {mode === "constructors" ? t("championship.viewDrivers") : t("championship.viewConstructors")}
          </button>

          <button onClick={() => setShowStandings(true)} className="btn btn-primary">
            {t("championship.fullStandings")}
          </button>
        </div>
      </div>

      {/* Overview grid (no page scroll) */}
      <div className="overview-grid">
        {/* Card: Top 10 */}
        <section className="card">
          <div className="card-header">
            <div className="card-title-container">
              <div className="card-title">
                {mode === "constructors" ? "Constructors Standings" : "Top10 Championship"}
              </div>
              <div className="card-subtitle">{t("championship.standings.subtitle")} {latestRaceWithResults?.round ?? "—"}</div>
            </div>
            <button onClick={() => setShowStandings(true)} className="btn btn-ghost">
              {t("championship.standings.expand")}
            </button>
          </div>

          {mode === "constructors" ? (
            <div className="card-body">
              <div className="mini-table">
                <div className="mini-head">
                  <span>#</span><span>{t("championship.standings.team")}</span><span className="mini-right">Pts</span>
                </div>
                {constructors.slice(0, 10).map((t, i) => (
                  <div className="mini-row" key={`${t.team}-${i}`}>
                    <span className="mini-rank">{i + 1}</span>
                    <span className="mini-name">
                      <img
                        className="mini-logo"
                        src={`/team-logos/${t.team}.png`}
                        alt={t.team}
                        onError={(e) => { e.currentTarget.style.display = "none"; }}
                      />
                      {t.team}
                    </span>
                    <span className="mini-right mini-pts">{t.total}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="card-body">
              <div className="mini-table">
                <div className="mini-head">
                  <span>#</span><span>{t("championship.standings.driver")}</span><span className="mini-right">Pts</span>
                </div>

                {top10.map((d, i) => (
                  <div className="mini-row" key={d.driver}>
                    <span className="mini-rank">{i + 1}</span>
                    <Link
                      to={`/STB/Driver/${encodeURIComponent(d.driver)}`}
                      className={`mini-name primary-link ${
                        ((claimedDriver?.name && d.driver.toLowerCase() === claimedDriver.name.toLowerCase()) ||
                          prefillDriver === d.driver)
                          ? "driver-link-season"
                          : ""
                      }`}
                    >
                      {d.driver}
                    </Link>
                    <span className="mini-right mini-pts">{d.totalPoints}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Card: Race results (scrollable) */}
        <section className="card">
          <div className="card-header">
            <div className="card-title-container">
              <div className="card-title">{t("championship.results.raceResults")}</div>
              <div className="card-subtitle">{t("championship.results.allRounds")}</div>
            </div>
          </div>

          <div className="card-body race-results-body">
            <div className="results-list">
              {[...races]
                .filter((r) => Array.isArray(r.raceResults) && r.raceResults.length > 0)
                .sort((a, b) => (b.round || 0) - (a.round || 0))
                .map((race) => {
                  const podium = [...race.raceResults]
                    .filter((x) => typeof x.position === "number")
                    .sort((a, b) => a.position - b.position)
                    .slice(0, 3);

                  return (
                    <Link
                      key={race.id}
                      to={`/STB/Race/${race.id}`}
                      className="result-row"
                    >
                      <div className="result-track">
                        {race.track?.name ?? "Unknown Track"}
                        <span className="result-round">
                          {" "}• R{race.round}
                        </span>
                      </div>

                      <div className="result-podium">
                        {podium.map((p) => (
                          <span key={p.position} className={`p-badge p${p.position}`}>
                            P{p.position} {safeName(p.driver)}
                          </span>
                        ))}
                      </div>
                    </Link>
                  );
                })}
            </div>
          </div>
        </section>

        {/* Card: Season stats */}
        <section className="card">
          <div className="card-header">
            <div className="card-title-container">
              <div className="card-title">{t("championship.Stats.seasonStats")}</div>
              <div className="card-subtitle">{t("championship.Stats.subtitle")}</div>
            </div>
          </div>

          <div className="card-body stats">
            <StatRow
              label={t("championship.Stats.mostWins")}
              value={overviewStats.mostWins ? `${overviewStats.mostWins.driver} (${overviewStats.mostWins.wins})` : "—"}
              link={overviewStats.mostWins ? `/STB/Driver/${encodeURIComponent(overviewStats.mostWins.driver)}` : null}
            />
            <StatRow
              label={t("championship.Stats.mostPodiums")}
              value={overviewStats.mostPodiums ? `${overviewStats.mostPodiums.driver} (${overviewStats.mostPodiums.podiums})` : "—"}
              link={overviewStats.mostPodiums ? `/STB/Driver/${encodeURIComponent(overviewStats.mostPodiums.driver)}` : null}
            />
            <StatRow
              label={t("championship.Stats.avgQuali")}
              value={
                overviewStats.bestAvgQualy
                  ? `${overviewStats.bestAvgQualy.driver} (${overviewStats.bestAvgQualy.avgQualy.toFixed(2)})`
                  : "—"
              }
              link={overviewStats.bestAvgQualy ? `/STB/Driver/${encodeURIComponent(overviewStats.bestAvgQualy.driver)}` : null}
            />
            <StatRow
              label={t("championship.Stats.posGained")}
              value={overviewStats.mostPosGained ? `${overviewStats.mostPosGained.driver} (${overviewStats.mostPosGained.posGain})` : "—"}
              link={overviewStats.mostPosGained ? `/STB/Driver/${encodeURIComponent(overviewStats.mostPosGained.driver)}` : null}
            />
            <StatRow
              label={t("championship.Stats.mostDnfs")}
              value={overviewStats.mostDNFs ? `${overviewStats.mostDNFs.driver} (${overviewStats.mostDNFs.dnfs})` : "—"}
              link={overviewStats.mostDNFs ? `/STB/Driver/${encodeURIComponent(overviewStats.mostDNFs.driver)}` : null}
            />
          </div>
        </section>
      </div>

      {/* Modal with full standings table */}
      {showStandings && (
        <StandingsModal
          onClose={() => setShowStandings(false)}
          title={`Season ${season} • Tier ${division}`}
        >
          <div className="modal-toolbar">
            <button onClick={downloadTableAsImage} className="btn btn-primary">
              {role === "Admin" ? "Download + post to Discord" : "Download Table"}
            </button>
            {shareStatus && <span className="share-status">{shareStatus}</span>}

            <button onClick={toggleChampionshipMode} className="btn btn-secondary">
              {mode === "constructors" ? "View Drivers Championship" : "View Constructors Championship"}
            </button>
          </div>

          {/* IMPORTANT: the capture ref stays on the table container */}
          <div ref={tableRef} id="championship-table" data-championship-root>
            {mode === "constructors" ? (
              <ConstructorsTable
                season={season}
                division={division}
                constructors={constructors}
              />
            ) : (
              <DriversTable
                season={season}
                division={division}
                sortedDrivers={sortedDrivers}
                fastestLapData={fastestLapData}
              />
            )}
          </div>
        </StandingsModal>
      )}
    </div>
  );
}

function StatRow({ label, value, link }) {
  return (
    <div className="stat-row">
      <div className="stat-label">{label}</div>
      <div className="stat-value">
        {link ? (
          <Link className="primary-link" to={link}>
            {value}
          </Link>
        ) : (
          value
        )}
      </div>
    </div>
  );
}

function StandingsModal({ title, onClose, children }) {
  // close on ESC
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // prevent body scroll while open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button className="modal-x" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------
// Full standings tables (mostly your original render)
// ---------------------------
function ConstructorsTable({ season, division, constructors }) {
  return (
    <div className="table-container constructors-view">
      <div className="constructors-table-wrapper">
        <table className="header-table constructors-header">
          <caption className="header-caption">
            Season {season} • Tier {division} <br />
            Constructors Championship
          </caption>

          <colgroup>
            <col className="col-pos" />
            <col className="col-team" />
            <col className="col-points" />
          </colgroup>

          <thead>
            <tr className="header-cols">
              <th>#</th>
              <th>Team</th>
              <th>Points</th>
            </tr>
          </thead>

          <tbody>
            {constructors.map((team, index) => (
              <tr key={team.team}>
                <td>
                  <strong>{index + 1}</strong>
                </td>

                <td className="team-cell">
                  <img
                    className="team-logo"
                    src={`/team-logos/${team.team}.png`}
                    alt={team.team}
                    onError={(e) => { e.currentTarget.style.display = "none"; }}
                  />
                  <span>{team.team}</span>
                </td>

                <td className="points-cell">{team.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DriversTable({ season, division, sortedDrivers, fastestLapData }) {
  const { t } = useTranslation();
  const rounds = sortedDrivers?.raceNumbers || [];
  const drivers = sortedDrivers?.drivers || [];
  const grouped = sortedDrivers?.groupedRaces || {};

  const raceOf = (round) => grouped[round]?.mainRace || grouped[round]?.sprintRace || null;
  const hasResults = (round) =>
    [grouped[round]?.mainRace, grouped[round]?.sprintRace].some((r) => r?.raceResults?.length > 0);

  // Extra info per driver: team colour (latest race), gap to the leader, change since the previous round.
  const extra = useMemo(() => {
    const done = rounds.filter(hasResults);
    const pts = (rec, r) => (typeof rec[r] === "number" ? rec[r] : 0);
    const totals = drivers.map((d) => d.totalPoints || 0);
    const leader = totals[0] || 0;
    const rankIn = (list, v) => 1 + list.filter((x) => x > v).length;

    let prev = null;
    if (done.length >= 2) {
      const before = done.slice(0, -1);
      prev = drivers.map((d) => ({
        total: before.reduce((sum, r) => sum + pts(d, r), 0),
        raced: before.some((r) => d[r] !== undefined),
      }));
    }
    const prevTotals = prev?.map((p) => p.total) || [];

    const teamOf = {};
    for (const r of done) {
      for (const race of [grouped[r]?.sprintRace, grouped[r]?.mainRace]) {
        for (const res of race?.raceResults || []) teamOf[safeName(res.driver)] = safeName(res.team);
      }
    }

    return drivers.map((d, i) => ({
      team: teamOf[d.driver] || null,
      gap: i === 0 ? 0 : leader - totals[i],
      change: prev && prev[i].raced ? rankIn(prevTotals, prev[i].total) - rankIn(totals, totals[i]) : null,
    }));
  }, [sortedDrivers]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ups/downs only between the 2nd round with results and the end of the season.
  // Before that (nothing to compare with) and after the last round the position is centred in the # column.
  const roundsDone = rounds.filter(hasResults).length;
  const showChange = roundsDone >= 2 && roundsDone < rounds.length;

  const isFastest = (raceId, driver) =>
    fastestLapData.some((lap) => lap.raceId === raceId && safeName(lap.driver) === driver);

  return (
    <div className="table-container standings">
      {/* One table: races scroll sideways, # / Driver (left) and Points (right) stay in view. */}
      <div className="standings-scroll">
        <table className="standings-table" style={{ "--race-count": rounds.length }}>
          <colgroup>
            <col className="col-pos" />
            <col className="col-chg" />
            <col className="col-driver" />
            {rounds.map((r) => (
              <col key={r} className="col-race" />
            ))}
            <col className="col-points" />
          </colgroup>

          <thead>
            <tr className="st-h1">
              <th rowSpan={2} colSpan={3} className="st-left st-corner">STB Championship</th>
              <th colSpan={rounds.length}>Season {season}</th>
              <th rowSpan={2} className="st-right st-corner">Tier {division}</th>
            </tr>
            <tr className="st-h2">
              {rounds.map((round) => {
                const race = raceOf(round);
                const country = race?.track?.country;
                return (
                  <th key={round} className={hasResults(round) ? "" : "st-upcoming"}>
                    <Link to={`/STB/Track/${encodeURIComponent(race?.track?.id)}`}>
                      {country ? <img src={`/flags/${country}.png`} alt={country} className="race-flag" /> : "N/A"}
                    </Link>
                  </th>
                );
              })}
            </tr>
            <tr className="st-h3">
              <th colSpan={2} className="st-left st-c1">#</th>
              <th className="st-left st-c2">Driver</th>
              {rounds.map((round) => {
                const race = raceOf(round);
                return (
                  <th key={round} className={hasResults(round) ? "" : "st-upcoming"}>
                    <Link className="primary-link" to={`/STB/Race/${race?.id}`}>
                      {race?.track?.countryCode}
                    </Link>
                  </th>
                );
              })}
              <th className="st-right">Points</th>
            </tr>
          </thead>

          <tbody>
            {drivers.map(({ driver, totalPoints, ...perRound }, index) => {
              const x = extra[index] || {};
              return (
                <tr key={driver}>
                  <td colSpan={showChange ? 1 : 2} className={`st-left st-c1 st-pos${showChange ? "" : " st-pos--full"}`}>
                    {index < 3 ? (
                      <span className={`pos-badge pos-badge--p${index + 1}`}>{index + 1}</span>
                    ) : (
                      <strong>{index + 1}</strong>
                    )}
                  </td>
                  {showChange && (
                    <td className="st-left st-c1b st-chg">
                      {x.change ? (
                        <span className={`st-change ${x.change > 0 ? "st-up" : "st-down"}`}>
                          {x.change > 0 ? "▲" : "▼"}
                          {Math.abs(x.change)}
                        </span>
                      ) : null}
                    </td>
                  )}

                  <td className="st-left st-c2 st-driver">
                    {x.team && (
                      // Team of the driver's latest race; colour stripe when there is no logo file.
                      <span className="st-logo" title={x.team} style={{ "--team": teamColor(x.team) }}>
                        <img
                          src={teamLogo(x.team)}
                          alt={x.team}
                          onError={(e) => e.currentTarget.parentElement.classList.add("no-logo")}
                        />
                      </span>
                    )}
                    <span className="st-name">
                      <Link to={`/STB/Driver/${encodeURIComponent(driver)}`} className="primary-link">
                        {driver}
                      </Link>
                    </span>
                  </td>

                  {rounds.map((round) => {
                    const race = raceOf(round);
                    if (!hasResults(round)) return <td key={round} className="st-upcoming" />;

                    const value = perRound[round];
                    const pos = sortedDrivers.racePositions?.[round]?.[driver];
                    const medal = value !== undefined && pos >= 1 && pos <= 3 ? ` st-medal st-medal--p${pos}` : "";
                    const fl = isFastest(race?.id, driver) ? " st-fl" : "";

                    return (
                      <td key={round} className={`st-race${medal}${fl}`}>
                        {value === undefined ? (
                          <span className="st-none">–</span>
                        ) : value === "DNF" ? (
                          <Link to={`/STB/Race/${race.id}`} className="race-dnf">DNF</Link>
                        ) : (
                          <Link to={`/STB/Race/${race.id}`} className="race-link">{value}</Link>
                        )}
                      </td>
                    );
                  })}

                  <td className="st-right st-points">
                    <strong>{totalPoints}</strong>
                    {x.gap > 0 && <span className="st-gap">−{x.gap}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="standings-legend">
        <span><i className="st-sw st-sw--p1" />{t("championship.legend.win", "Win")}</span>
        <span><i className="st-sw st-sw--p2" />{t("championship.legend.second", "2nd")}</span>
        <span><i className="st-sw st-sw--p3" />{t("championship.legend.third", "3rd")}</span>
        <span><i className="st-sw st-sw--fl" />{t("championship.legend.fastestLap", "Fastest lap")}</span>
        <span><b className="race-dnf">DNF</b> {t("championship.legend.dnf", "Did not finish")}</span>
        <span><b className="st-none">–</b> {t("championship.legend.notStarted", "Did not race")}</span>
        <span><i className="st-sw st-sw--upcoming" />{t("championship.legend.upcoming", "No result yet")}</span>
        <span><b className="st-gap">−12</b> {t("championship.legend.gap", "Points behind the leader")}</span>
      </div>
    </div>
  );
}

export default ChampionshipPage;
