import React, { useEffect, useState } from "react";
import { fetchSiteStats } from "./lib/stats.js";

export function useSiteStats() {
  const [state, setState] = useState({ stats: null, missing: false });
  useEffect(() => {
    let live = true;
    fetchSiteStats()
      .then((stats) => live && setState({ stats, missing: false }))
      .catch((e) => live && setState({ stats: null, missing: /site_stats|site_events|PGRST202|schema cache/i.test(`${e && e.code} ${e && e.message}`) }));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

export function VisitorSummary({ stats, missing }) {
  if (missing) return <p className="scan-hint">To see website visitors here, run supabase/site-stats.sql in the Supabase SQL Editor.</p>;
  if (!stats) return null;
  return (
    <p className="visit-line">
      <b>Website visitors</b> (not counting your devices): {stats.today} today · {stats.week} in 7 days · {stats.month} in 30 days · {stats.calls} call taps and {stats.texts} text taps in 30 days
    </p>
  );
}

export function CarViews({ stats, carId }) {
  if (!stats) return null;
  const c = (stats.cars || {})[carId] || { views: 0, week: 0, contacts: 0 };
  return (
    <p className="row-meta">
      👁 {c.views} view{c.views === 1 ? "" : "s"} · {c.week} this week · {c.contacts} call/text tap{c.contacts === 1 ? "" : "s"}
    </p>
  );
}
