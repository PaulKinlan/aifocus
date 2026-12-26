-- Store the verified Fabric webhook challenge secret for signing outbound
-- inbox replies with `fabric-signature: sha256=<hmac>` (Fabric v307).
ALTER TABLE fabric_inbox_threads ADD COLUMN reply_to_secret TEXT;
