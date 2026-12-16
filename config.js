// Where the games are stored. Both values are public by design: the database only
// answers through functions that check each person's link (see supabase/setup.sql).
window.PG_CONFIG = {
  url: 'SUPABASE_URL',
  key: 'SUPABASE_PUBLISHABLE_KEY',
};
