-- Device session mirror: the title a local desktop observed, carried by a
-- publication import so a hosted session list can show it. The mirror itself is
-- local only; D1 holds no external key and no folder name. Apply before Worker
-- code that imports a titled session.
ALTER TABLE agent_sessions ADD COLUMN observed_title TEXT;
