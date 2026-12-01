import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createTenantApiHandler, jsonResponse } from './gateway.ts'

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Server configuration missing.' }, 500)
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey)

  const handler = createTenantApiHandler({
    invokeQuery: async ({ keyHash, resource, params }) => {
      const { data, error } = await supabase.rpc('fn_api_query_tenant_data', {
        p_key_hash: keyHash,
        p_resource: resource,
        p_params: params,
      })

      if (error) {
        return { ok: false, status: 500, error: error.message }
      }

      const res = data as { ok?: boolean; status?: number; payload?: unknown; error?: string } | null
      if (!res || !res.ok) {
        return {
          ok: false,
          status: res?.status || 400,
          error: res?.error || 'Query execution failed',
        }
      }

      return {
        ok: true,
        status: res.status || 200,
        payload: res.payload,
      }
    },
  })

  return handler(req)
})
