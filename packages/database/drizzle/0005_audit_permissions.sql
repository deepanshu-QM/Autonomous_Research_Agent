REVOKE UPDATE, DELETE, TRUNCATE ON "security_audit" FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION reject_security_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'security audit is append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER security_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON security_audit
FOR EACH STATEMENT EXECUTE FUNCTION reject_security_audit_change();
