-- Task 25 wave D: an employee budget must be above zero (or null for no cap). A stored 0 (older builds allowed it)
-- would make every edit, copy or import of that employee fail validation, so it becomes "no cap".
UPDATE employees SET budget_usd = NULL WHERE budget_usd IS NOT NULL AND budget_usd <= 0;
