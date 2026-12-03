// Starts the registry API.  Usage:  node src/main.ts

import { loadConfig } from './config.ts'
import { serve } from './http.ts'
import { JsonLedger } from './ledger.ts'
import { RegistryService } from './service.ts'

const log = (...args: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...args)

const cfg = await loadConfig()
const ledger = new JsonLedger(cfg.ledgerUrl, cfg.ledgerUser, cfg.auth)
const service = new RegistryService(ledger, cfg.admin)
await serve(service, cfg.port, log)
log(`registry API for ${cfg.admin.split('::')[0]} on ${cfg.network}: http://localhost:${cfg.port}`)
