ALTER TABLE reports DROP CONSTRAINT reports_kind_check;
ALTER TABLE reports ADD CONSTRAINT reports_kind_check
  CHECK (kind IN ('monitoring', 'students', 'nutrition', 'expenditure', 'suppliers'));
