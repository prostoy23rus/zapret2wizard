-- dpi_diagnostics.lua — Deep DPI, TLS phase, TCP16, DNS A/AAAA vs DoH,
-- and real YouTube Innertube + Range video delivery diagnostics.
-- Pure Lua 5.1+ compatible with OpenWrt Lua 5.1 and CI Lua 5.4:
-- no bitwise operators, no \x escapes, no goto, no p:close() rc reliance.

local M = {}

local function trim(s)
    return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function lower(s)
    return trim(s):lower()
end

local function round1(v)
    return math.floor((tonumber(v) or 0) * 10 + 0.5) / 10
end

local function round2(v)
    return math.floor((tonumber(v) or 0) * 100 + 0.5) / 100
end

local function round3(v)
    return math.floor((tonumber(v) or 0) * 1000 + 0.5) / 1000
end

local function sh_quote(s)
    return "'" .. tostring(s or ""):gsub("'", "'\\''") .. "'"
end

local function json_esc(s)
    return (tostring(s or "")
        :gsub("\\", "\\\\")
        :gsub('"', '\\"')
        :gsub("\r", "\\r")
        :gsub("\n", "\\n")
        :gsub("\t", "\\t"))
end

local function is_array(t)
    if type(t) ~= "table" then return false end
    local n = 0
    for k, _ in pairs(t) do
        if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then return false end
        if k > n then n = k end
    end
    return n == #t
end

function M.to_json(v)
    local tv = type(v)
    if tv == "nil" then return "null"
    elseif tv == "boolean" then return v and "true" or "false"
    elseif tv == "number" then
        if v ~= v or v == math.huge or v == -math.huge then return "0" end
        return tostring(v)
    elseif tv == "string" then
        return '"' .. json_esc(v) .. '"'
    elseif tv == "table" then
        if is_array(v) then
            local parts = {}
            for i = 1, #v do parts[#parts + 1] = M.to_json(v[i]) end
            return "[" .. table.concat(parts, ",") .. "]"
        else
            local keys = {}
            for k, _ in pairs(v) do keys[#keys + 1] = tostring(k) end
            table.sort(keys)
            local parts = {}
            for _, k in ipairs(keys) do
                parts[#parts + 1] = '"' .. json_esc(k) .. '":' .. M.to_json(v[k])
            end
            return "{" .. table.concat(parts, ",") .. "}"
        end
    end
    return "null"
end

local function parse_json(raw)
    if type(raw) ~= "string" or raw == "" then return nil end
    local ok, mod = pcall(require, "luci.jsonc")
    if ok and mod and type(mod.parse) == "function" then
        local pok, val = pcall(mod.parse, raw)
        if pok and type(val) == "table" then return val end
    end
    local ok2, dk = pcall(require, "dkjson")
    if ok2 and dk and type(dk.decode) == "function" then
        local pok, val = pcall(dk.decode, raw)
        if pok and type(val) == "table" then return val end
    end
    return nil
end

local function default_read_file(path, limit)
    local f = io.open(path, "rb")
    if not f then return nil end
    local data = limit and f:read(limit) or f:read("*a")
    f:close()
    return data
end

local function default_clock_ms()
    local ok, nixio = pcall(require, "nixio")
    if ok and nixio and type(nixio.gettimeofday) == "function" then
        local sec, usec = nixio.gettimeofday()
        if sec then
            return (tonumber(sec) or 0) * 1000 + math.floor((tonumber(usec) or 0) / 1000)
        end
    end
    local up = default_read_file("/proc/uptime", 128)
    if up then
        local s = up:match("^%s*([0-9]+%.?[0-9]*)")
        if s then return math.floor((tonumber(s) or 0) * 1000) end
    end
    return os.time() * 1000
end

local function make_temp_dir()
    local p = io.popen("umask 077; mktemp -d /tmp/bcw-dpidiag.XXXXXX 2>/dev/null", "r")
    if not p then return nil end
    local out = p:read("*a") or ""
    pcall(function() p:close() end)
    local dir = trim(out)
    if dir == "" or not dir:match("^/tmp/bcw%-dpidiag%.") then return nil end
    return dir
end

local function rm_dir(dir)
    if dir and dir:match("^/tmp/bcw%-dpidiag%.") then
        os.execute("rm -rf " .. sh_quote(dir) .. " >/dev/null 2>&1")
    end
end

local function default_exec(cmd)
    local dir = make_temp_dir()
    if not dir then
        return { rc = -1, stdout = "", stderr = "mktemp_failed" }
    end
    local err_f = dir .. "/err"
    local rc_f = dir .. "/rc"
    local wrapped = "{ " .. cmd .. "; } 2>" .. sh_quote(err_f) .. "; printf '%s' $? >" .. sh_quote(rc_f)
    local p = io.popen(wrapped, "r")
    local stdout = ""
    if p then
        stdout = p:read("*a") or ""
        pcall(function() p:close() end)
    end
    local stderr = default_read_file(err_f, 16384) or ""
    local rc_raw = default_read_file(rc_f, 32) or ""
    rm_dir(dir)
    local rc = tonumber(trim(rc_raw)) or -1
    return { rc = rc, stdout = stdout, stderr = stderr }
end

local function default_stream_exec(curl_args_str, chunk_size, clock_ms)
    local clk = clock_ms or default_clock_ms
    local csize = tonumber(chunk_size) or 16384
    local dir = make_temp_dir()
    if not dir then
        return {
            rc = -1, bytes = 0, ttfb_ms = 0, elapsed_ms = 0, transfer_ms = 0,
            max_gap_ms = 0, stall_count = 0, headers = "", stderr = "mktemp_failed"
        }
    end
    local hdr_f = dir .. "/hdr"
    local err_f = dir .. "/err"
    local rc_f = dir .. "/rc"
    local cmd = "curl -N -D " .. sh_quote(hdr_f) .. " " .. curl_args_str ..
        " 2>" .. sh_quote(err_f) .. "; printf '%s' $? >" .. sh_quote(rc_f)
    local t0 = clk()
    local p = io.popen(cmd, "rb")
    if not p then
        rm_dir(dir)
        return {
            rc = -1, bytes = 0, ttfb_ms = 0, elapsed_ms = 0, transfer_ms = 0,
            max_gap_ms = 0, stall_count = 0, headers = "", stderr = "popen_failed"
        }
    end
    local bytes = 0
    local ttfb_ms = nil
    local last_chunk_ms = nil
    local max_gap_ms = 0
    local stall_count = 0
    while true do
        local chunk = p:read(csize)
        if not chunk or #chunk == 0 then break end
        local now = clk()
        if ttfb_ms == nil then
            ttfb_ms = math.max(1, now - t0)
        end
        if last_chunk_ms ~= nil then
            local gap = math.max(0, now - last_chunk_ms)
            if gap > max_gap_ms then max_gap_ms = gap end
            if gap >= 500 then stall_count = stall_count + 1 end
        end
        last_chunk_ms = now
        bytes = bytes + #chunk
    end
    pcall(function() p:close() end)
    local t_end = clk()
    local elapsed_ms = math.max(1, t_end - t0)
    local transfer_ms = ttfb_ms and math.max(0, elapsed_ms - ttfb_ms) or 0
    local headers = default_read_file(hdr_f, 32768) or ""
    local stderr = default_read_file(err_f, 16384) or ""
    local rc_raw = default_read_file(rc_f, 32) or ""
    rm_dir(dir)
    return {
        rc = tonumber(trim(rc_raw)) or -1,
        bytes = bytes,
        ttfb_ms = ttfb_ms or 0,
        elapsed_ms = elapsed_ms,
        transfer_ms = transfer_ms,
        max_gap_ms = max_gap_ms,
        stall_count = stall_count,
        headers = headers,
        stderr = stderr,
    }
end

function M.parse_http_headers(raw)
    if type(raw) ~= "string" or raw == "" then
        return { http_code = 0, content_length = nil, content_range = nil }
    end
    local final = nil
    local current = nil
    for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
        line = line:gsub("\r$", "")
        local code = line:match("^HTTP/%d[%.%d]*%s+(%d%d%d)")
        if code then
            current = { http_code = tonumber(code), content_length = nil, content_range = nil }
            final = current
        elseif current and line == "" then
            current = nil
        elseif current then
            local k, v = line:match("^([^:%s]+):%s*(.-)%s*$")
            if k then
                k = k:lower()
                if k == "content-length" then
                    local n = tonumber(v)
                    if n then current.content_length = n end
                elseif k == "content-range" then
                    local a, b, total = v:lower():match("^bytes%s+(%d+)%-(%d+)/(%d+)$")
                    if not a then a, b = v:lower():match("^bytes%s+(%d+)%-(%d+)/%*$") end
                    if a and b then
                        current.content_range = {
                            start = tonumber(a),
                            finish = tonumber(b),
                            total = total and tonumber(total) or nil,
                        }
                    end
                end
            end
        end
    end
    return final or { http_code = 0, content_length = nil, content_range = nil }
end

local function unescape_player_url(u)
    if type(u) ~= "string" then return "" end
    return (u
        :gsub("\\u0026", "&")
        :gsub("\\u003d", "=")
        :gsub("\\u0025", "%%")
        :gsub("\\/", "/"))
end

local function is_valid_googlevideo_url(u)
    if type(u) ~= "string" or u == "" then return false end
    local host = u:match("^https?://([^/%?:]+)")
    if not host then return false end
    host = host:lower()
    if not (host == "googlevideo.com" or host:match("%.googlevideo%.com$")) then
        return false
    end
    return u:find("videoplayback", 1, true) ~= nil
end

local function url_host(u)
    if type(u) ~= "string" then return "" end
    return (u:match("^https?://([^/%?:]+)") or ""):lower()
end

function M.extract_youtube_stream(watch_html, exec_fn, video_id)
    local run = exec_fn or default_exec
    local vid = video_id or "dQw4w9WgXcQ"
    if type(watch_html) ~= "string" or watch_html == "" then
        return {
            url = nil, mode = "fallback_static", source = "none",
            status = "EMPTY_WATCH", detail = "empty_watch_html", base_js = nil,
        }
    end

    local decoded = unescape_player_url(watch_html)
    local base_js = decoded:match('(/s/player/[^"\'%s\\<>]+/base%.js)')
    local has_cipher = decoded:find('"signatureCipher"', 1, true) ~= nil or
        decoded:find('"cipher"', 1, true) ~= nil

    -- Step A: direct plain URL inside watch HTML
    for candidate in decoded:gmatch('"url"%s*:%s*"(https?://[^"%s\r\n]+)"') do
        local u = unescape_player_url(candidate)
        if is_valid_googlevideo_url(u) then
            return {
                url = u, mode = "videoplayback", source = "watch_html",
                status = "URL_EXTRACTED", detail = "plain_watch_url", base_js = base_js,
            }
        end
    end

    -- Step B: dynamically read INNERTUBE_API_KEY + clientVersion from page
    local api_key = decoded:match('"INNERTUBE_API_KEY"%s*:%s*"([^"]+)"')
    local web_ver = decoded:match('"clientVersion"%s*:%s*"([^"]+)"') or "2.20261205.01.00"
    if api_key and api_key ~= "" then
        local clients = {
            {
                name = "ANDROID",
                version = "20.10.38",
                ua = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
            },
            {
                name = "IOS",
                version = "20.10.4",
                ua = "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1 like Mac OS X)",
            },
        }
        for _, cl in ipairs(clients) do
            local body = string.format(
                '{"videoId":"%s","context":{"client":{"clientName":"%s","clientVersion":"%s","hl":"ru","gl":"RU"}},"playbackContext":{"contentPlaybackContext":{"html5Preference":"HTML5_PREF_WANTS"}}}',
                json_esc(vid), json_esc(cl.name), json_esc(cl.version)
            )
            local player_url = "https://www.youtube.com/youtubei/v1/player?key=" .. api_key
            local cmd = "curl -4 -sS --connect-timeout 3 -m 7 -X POST " ..
                "-H " .. sh_quote("Content-Type: application/json; charset=UTF-8") .. " " ..
                "-H " .. sh_quote("Accept: application/json") .. " " ..
                "-A " .. sh_quote(cl.ua) .. " " ..
                "--data " .. sh_quote(body) .. " " ..
                sh_quote(player_url)
            local res = run(cmd)
            if res and res.rc == 0 and type(res.stdout) == "string" and res.stdout ~= "" then
                local parsed = parse_json(res.stdout)
                if parsed and type(parsed.streamingData) == "table" then
                    local sd = parsed.streamingData
                    for _, lkey in ipairs({ "adaptiveFormats", "formats" }) do
                        local lst = sd[lkey]
                        if type(lst) == "table" then
                            for _, fmt in ipairs(lst) do
                                if type(fmt) == "table" and type(fmt.url) == "string" and is_valid_googlevideo_url(fmt.url) then
                                    return {
                                        url = fmt.url,
                                        mode = "videoplayback",
                                        source = "innertube_" .. cl.name:lower(),
                                        status = "URL_EXTRACTED",
                                        detail = "innertube_" .. cl.name:lower() .. "_direct_url",
                                        base_js = base_js,
                                    }
                                end
                                if type(fmt) == "table" and (fmt.signatureCipher or fmt.cipher) then
                                    has_cipher = true
                                end
                            end
                        end
                    end
                else
                    -- Regex fallback if JSON library could not decode response
                    local dec_resp = unescape_player_url(res.stdout)
                    for candidate in dec_resp:gmatch('"url"%s*:%s*"(https?://[^"%s\r\n]+)"') do
                        if is_valid_googlevideo_url(candidate) then
                            return {
                                url = candidate,
                                mode = "videoplayback",
                                source = "innertube_" .. cl.name:lower(),
                                status = "URL_EXTRACTED",
                                detail = "innertube_" .. cl.name:lower() .. "_regex_url",
                                base_js = base_js,
                            }
                        end
                    end
                    if dec_resp:find('"signatureCipher"', 1, true) or dec_resp:find('"cipher"', 1, true) then
                        has_cipher = true
                    end
                end
            end
        end
    end

    if has_cipher then
        return {
            url = nil, mode = "fallback_static", source = "none",
            status = "CIPHER_REQUIRED", detail = "encrypted_signature_fallback_static",
            base_js = base_js, client_version = web_ver,
        }
    end
    return {
        url = nil, mode = "fallback_static", source = "none",
        status = "URL_NOT_EXPOSED", detail = "no_direct_stream_url",
        base_js = base_js, client_version = web_ver,
    }
end

local function median_sorted(arr)
    if #arr == 0 then return nil end
    local sorted = {}
    for i = 1, #arr do sorted[i] = arr[i] end
    table.sort(sorted)
    local mid = math.floor(#sorted / 2)
    if (#sorted % 2) == 0 then
        return round3((sorted[mid] + sorted[mid + 1]) / 2.0), sorted[1], sorted[#sorted]
    end
    return round3(sorted[mid + 1]), sorted[1], sorted[#sorted]
end

local function run_range_sample(url, range_bytes, stream_fn, clock_ms)
    local rbytes = math.max(65536, math.min(524288, tonumber(range_bytes) or 262144))
    local args = "-4 -sS -r 0-" .. tostring(rbytes - 1) ..
        " --connect-timeout 3 -m 10" ..
        " -H " .. sh_quote("Referer: https://www.youtube.com/") ..
        " -A " .. sh_quote("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36") ..
        " " .. sh_quote(url)
    local sr = stream_fn(args, 16384, clock_ms)
    local hdr = M.parse_http_headers(sr.headers or "")
    local code = tonumber(hdr.http_code) or 0
    local bytes = tonumber(sr.bytes) or 0
    local elapsed_ms = math.max(1, tonumber(sr.elapsed_ms) or 1)
    local ttfb_ms = tonumber(sr.ttfb_ms) or 0
    local transfer_ms = tonumber(sr.transfer_ms) or 0
    local max_gap_ms = tonumber(sr.max_gap_ms) or 0
    local stall_count = tonumber(sr.stall_count) or 0

    local e2e_mbps = round3((bytes * 8.0) / (elapsed_ms * 1000.0))
    local goodput_mbps = e2e_mbps
    if transfer_ms >= 50 and bytes > 0 then
        goodput_mbps = round3((bytes * 8.0) / (transfer_ms * 1000.0))
    end

    local range_ok = false
    local detail = "unexpected_http_or_empty"
    if sr.rc ~= 0 and bytes < rbytes then
        detail = "curl_rc_" .. tostring(sr.rc)
    elseif code == 206 and hdr.content_range then
        local cr = hdr.content_range
        local expected = math.min(rbytes, cr.finish - cr.start + 1)
        if cr.start == 0 and expected > 0 and bytes >= expected then
            range_ok = true
            detail = "valid_complete_partial_content"
        else
            detail = "partial_body_truncated"
        end
    elseif code == 200 and bytes >= rbytes then
        range_ok = true
        detail = "complete_range_ignored_200"
    elseif code == 403 or code == 404 then
        detail = "http_" .. tostring(code)
    end

    return {
        ok = range_ok,
        rc = sr.rc,
        http_code = code,
        bytes = bytes,
        ttfb_ms = ttfb_ms,
        elapsed_ms = elapsed_ms,
        transfer_ms = transfer_ms,
        e2e_mbps = e2e_mbps,
        goodput_mbps = goodput_mbps,
        max_gap_ms = max_gap_ms,
        stall_count = stall_count,
        detail = detail,
    }
end

function M.discover_ggc_cluster(exec_fn)
    local run = exec_fn or default_exec
    local urls = {
        "https://redirector.googlevideo.com/report_mapping?di=no",
        "http://redirector.googlevideo.com/report_mapping?di=no",
    }
    for _, u in ipairs(urls) do
        local r = run("curl -4 -sS --connect-timeout 2 -m 4 " .. sh_quote(u))
        if r and r.rc == 0 and type(r.stdout) == "string" and r.stdout ~= "" then
            local raw = trim(r.stdout)
            local host = raw:match("=>%s*([A-Za-z0-9%.%-]+%.googlevideo%.com)")
            local cluster = raw:match("=>%s*([A-Za-z0-9%-]+)")
            if host or cluster then
                return { ok = true, raw = raw, cluster = cluster or "", host = host or "" }
            end
        end
    end
    return { ok = false, raw = "", cluster = "", host = "" }
end

function M.probe_youtube_delivery(opts)
    opts = opts or {}
    local run = opts.exec or default_exec
    local srun = opts.stream_exec or default_stream_exec
    local clk = opts.clock_ms or default_clock_ms
    local range_bytes = tonumber(opts.range_bytes) or 262144
    local video_id = opts.video_id or "dQw4w9WgXcQ"

    local ggc = opts.ggc or M.discover_ggc_cluster(run)
    local watch_url = "https://www.youtube.com/watch?v=" .. video_id
    local wres = run("curl -4 -sS --connect-timeout 3 -m 8 -A " ..
        sh_quote("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36") ..
        " " .. sh_quote(watch_url))

    local watch_ok = (wres and wres.rc == 0 and type(wres.stdout) == "string" and #wres.stdout > 0)
    local extracted = M.extract_youtube_stream(watch_ok and wres.stdout or "", run, video_id)

    local test_url = extracted.url
    local stream_mode = "videoplayback"
    if not test_url or test_url == "" then
        stream_mode = "fallback_static"
        if extracted.base_js and extracted.base_js ~= "" then
            test_url = "https://www.youtube.com" .. extracted.base_js
        else
            test_url = "https://dl.google.com/chrome/install/ChromeStandaloneSetup64.exe"
        end
    end

    local stream_host = url_host(test_url)
    local probe_ggc_host = (stream_mode == "videoplayback" and stream_host ~= "") and stream_host or ggc.host
    if stream_host == "" and ggc.host ~= "" then
        stream_host = ggc.host
    end

    -- Optional quick GGC /generate_204 reachability check on real GGC hostname
    local ggc_204_ok = nil
    local ggc_204_ms = nil
    if probe_ggc_host ~= "" then
        local gres = run("curl -4 -sS -o /dev/null --connect-timeout 2 -m 3 -w " ..
            sh_quote("%{http_code}|%{time_appconnect}") .. " " ..
            sh_quote("https://" .. probe_ggc_host .. "/generate_204"))
        if gres and type(gres.stdout) == "string" then
            local gc, gt = gres.stdout:match("^(%d+)|([0-9%.]+)")
            if gc and gc ~= "000" then
                ggc_204_ok = true
                ggc_204_ms = math.floor((tonumber(gt) or 0) * 1000 + 0.5)
            elseif gres.rc ~= nil then
                ggc_204_ok = false
            end
        end
    end

    local samples = {}
    local s1 = run_range_sample(test_url, range_bytes, srun, clk)
    samples[1] = s1

    local need_repeat = s1.ok and (
        s1.goodput_mbps < 2.0 or
        s1.e2e_mbps < 1.5 or
        s1.ttfb_ms >= 800 or
        s1.stall_count > 0 or
        s1.max_gap_ms >= 500
    )
    if need_repeat then
        samples[2] = run_range_sample(test_url, range_bytes, srun, clk)
    end

    local e2e_rates, gp_rates = {}, {}
    local total_stalls, max_gap_ms, ok_samples = 0, 0, 0
    local best_ttfb = s1.ttfb_ms
    for _, sp in ipairs(samples) do
        if sp.max_gap_ms > max_gap_ms then max_gap_ms = sp.max_gap_ms end
        total_stalls = total_stalls + sp.stall_count
        if sp.ok then
            ok_samples = ok_samples + 1
            e2e_rates[#e2e_rates + 1] = sp.e2e_mbps
            gp_rates[#gp_rates + 1] = sp.goodput_mbps
            if sp.ttfb_ms > 0 and (best_ttfb == 0 or sp.ttfb_ms < best_ttfb) then
                best_ttfb = sp.ttfb_ms
            end
        end
    end

    local med_e2e, min_e2e, max_e2e = median_sorted(e2e_rates)
    local med_gp = median_sorted(gp_rates)

    local status
    if stream_mode == "videoplayback" then
        if ok_samples == 0 then
            status = "DELIVERY_BLOCKED"
        elseif total_stalls > 0 or max_gap_ms >= 500 then
            status = "DELIVERY_STALLS"
        elseif (med_gp and med_gp < 2.0) or (med_e2e and med_e2e < 1.5) then
            status = "DELIVERY_SLOW"
        else
            status = "DELIVERY_OK"
        end
    else
        if ok_samples == 0 then
            status = "FALLBACK_FAIL"
        elseif total_stalls > 0 or max_gap_ms >= 500 then
            status = "FALLBACK_STALLS"
        elseif (med_gp and med_gp < 2.0) or (med_e2e and med_e2e < 1.5) then
            status = "FALLBACK_SLOW"
        else
            status = "FALLBACK_OK"
        end
    end

    return {
        ok = true,
        checked_at = os.time(),
        status = status,
        stream_mode = stream_mode,
        extraction_status = extracted.status,
        extraction_source = extracted.source,
        watch_ok = watch_ok,
        ggc_cluster = ggc.cluster,
        ggc_host = probe_ggc_host,
        ggc_204_ok = ggc_204_ok,
        ggc_204_ms = ggc_204_ms,
        stream_host = stream_host,
        test_url = test_url,
        ttfb_ms = s1.ttfb_ms,
        best_ttfb_ms = best_ttfb,
        bytes = s1.bytes,
        http_code = s1.http_code,
        e2e_mbps = s1.e2e_mbps,
        goodput_mbps = s1.goodput_mbps,
        median_mbps = med_e2e or 0,
        min_mbps = min_e2e or 0,
        max_mbps = max_e2e or 0,
        median_goodput_mbps = med_gp or 0,
        max_gap_ms = max_gap_ms,
        stall_count = total_stalls,
        samples_count = #samples,
        samples = samples,
    }
end

function M.probe_tcp16(opts)
    opts = opts or {}
    local srun = opts.stream_exec or default_stream_exec
    local clk = opts.clock_ms or default_clock_ms
    local url = opts.url
    if not url or url == "" then
        if opts.domain and opts.domain ~= "" then
            url = "https://" .. opts.domain .. "/"
        else
            url = "https://dl.google.com/chrome/install/ChromeStandaloneSetup64.exe"
        end
    end
    local host = url_host(url)
    local args = "-4 -sS -r 0-65535 --connect-timeout 3 -m 6 " .. sh_quote(url)
    local sr = srun(args, 4096, clk)
    local bytes = tonumber(sr.bytes) or 0
    local rc = tonumber(sr.rc) or -1
    local err_l = lower(sr.stderr or "")
    local has_drop_sig = (rc ~= 0) or
        (err_l:find("reset", 1, true) ~= nil) or
        (err_l:find("timeout", 1, true) ~= nil) or
        (err_l:find("timed out", 1, true) ~= nil) or
        (err_l:find("closed", 1, true) ~= nil) or
        (err_l:find("partial", 1, true) ~= nil) or
        (err_l:find("recv failure", 1, true) ~= nil) or
        (err_l:find("eof", 1, true) ~= nil)

    local status, detail
    if bytes >= 32768 and rc == 0 then
        status = "TCP16_OK"
        detail = "full_read"
    elseif bytes >= 12288 and bytes <= 24576 and has_drop_sig then
        status = "TCP16_DROP"
        detail = "drop_in_12_24kb_window"
    elseif bytes > 0 and rc == 0 then
        status = "TCP16_INCONCLUSIVE"
        detail = "graceful_short_eof"
    elseif bytes == 0 then
        status = "TCP16_FAIL"
        detail = "handshake_or_connect_failed"
    else
        status = "TCP16_FAIL"
        detail = "transport_error_rc_" .. tostring(rc)
    end

    return {
        status = status,
        detail = detail,
        host = host,
        url = url,
        bytes = bytes,
        rc = rc,
        elapsed_ms = tonumber(sr.elapsed_ms) or 0,
        in_window = (bytes >= 12288 and bytes <= 24576),
    }
end

function M.classify_tls_probe(rc, metrics_str, stderr)
    rc = tonumber(rc) or -1
    local err_l = lower(stderr or "")
    local code, tc_s, tt_s, tb_s = tostring(metrics_str or ""):match("^([^|]*)|([^|]*)|([^|]*)|([^|]*)")
    code = trim(code or "000")
    if code == "" then code = "000" end
    local tc = tonumber(tc_s) or 0
    local tt = tonumber(tt_s) or 0
    local tb = tonumber(tb_s) or 0
    local conn_ms = math.floor(tc * 1000 + 0.5)
    local tls_ms = math.floor(tt * 1000 + 0.5)
    local ttfb_ms = math.floor(tb * 1000 + 0.5)

    local is_reset = (err_l:find("reset", 1, true) ~= nil) or
        (err_l:find("broken pipe", 1, true) ~= nil) or
        (err_l:find("eof", 1, true) ~= nil) or
        (err_l:find("recv failure", 1, true) ~= nil)
    local is_timeout = (rc == 28) or (err_l:find("timed out", 1, true) ~= nil) or (err_l:find("timeout", 1, true) ~= nil)

    local status, phase
    if tt > 0 and code ~= "000" then
        status, phase = "OK", "ok"
    elseif tt > 0 and code == "000" then
        phase = "post_handshake"
        if is_reset or rc == 56 then
            status = "RST_POST"
        else
            status = "DRP_POST"
        end
    elseif tc > 0 and tt == 0 then
        phase = "client_hello"
        if err_l:find("alert", 1, true) then
            status = "TLS_ALERT"
        elseif is_reset or rc == 35 or rc == 56 then
            status = "RST_CH"
        elseif is_timeout then
            status = "DRP_CH"
        else
            status = "TLS_ERR"
        end
    else
        phase = "tcp_connect"
        status = is_reset and "TCP_RST" or "TCP_TIMEOUT"
    end

    return {
        status = status,
        phase = phase,
        http_code = code,
        conn_ms = conn_ms,
        tls_ms = tls_ms,
        ttfb_ms = ttfb_ms,
        rc = rc,
    }
end

function M.verdict_tls_row(http_st, t12_st, t13_st)
    if t12_st == "OK" and t13_st == "OK" then
        return "OK"
    elseif t12_st == "RST_POST" or t13_st == "RST_POST" or t12_st == "DRP_POST" or t13_st == "DRP_POST" then
        return "DPI_POST_HS"
    elseif t12_st == "OK" or t13_st == "OK" then
        return "PARTIAL_TLS"
    elseif t12_st == "RST_CH" or t13_st == "RST_CH" then
        return "DPI_RST_CH"
    elseif t12_st == "DRP_CH" or t13_st == "DRP_CH" then
        return "DPI_DROP_CH"
    elseif (t12_st == "TCP_TIMEOUT" or t12_st == "TCP_RST") and
           (t13_st == "TCP_TIMEOUT" or t13_st == "TCP_RST") and
           http_st ~= "OK" then
        return "IP_BLOCK"
    end
    return "TLS_ERROR"
end

local function classify_http_probe(rc, metrics_str, stderr)
    rc = tonumber(rc) or -1
    local err_l = lower(stderr or "")
    local code, tc_s = tostring(metrics_str or ""):match("^([^|]*)|([^|]*)")
    code = trim(code or "000")
    if code ~= "000" and code ~= "" then
        return "OK", math.floor((tonumber(tc_s) or 0) * 1000 + 0.5)
    end
    if err_l:find("reset", 1, true) or rc == 56 then
        return "RST", 0
    elseif rc == 28 or err_l:find("timed out", 1, true) or err_l:find("timeout", 1, true) then
        return "TCP_TIMEOUT", 0
    end
    return "ERR", 0
end

local function run_tls_curl(run, host, tls_flag)
    local fmt = "%{http_code}|%{time_connect}|%{time_appconnect}|%{time_starttransfer}"
    local cmd = "curl -4 -sS -o /dev/null --connect-timeout 2 -m 4 " ..
        tls_flag .. " -w " .. sh_quote(fmt) .. " " .. sh_quote("https://" .. host .. "/")
    local r = run(cmd)
    if r and r.rc == 2 and tls_flag:find("--tls-max", 1, true) then
        -- Fallback for curl builds without --tls-max
        cmd = "curl -4 -sS -o /dev/null --connect-timeout 2 -m 4 --tlsv1.2 -w " ..
            sh_quote(fmt) .. " " .. sh_quote("https://" .. host .. "/")
        r = run(cmd)
    end
    return M.classify_tls_probe(r and r.rc or -1, r and r.stdout or "", r and r.stderr or "")
end

function M.probe_tls_matrix(opts)
    opts = opts or {}
    local run = opts.exec or default_exec
    local defaults = {
        "www.youtube.com",
        "youtubei.googleapis.com",
        (opts.ggc_host and opts.ggc_host ~= "") and opts.ggc_host or "manifest.googlevideo.com",
        "discord.com",
        "www.instagram.com",
    }
    local hosts, seen = {}, {}
    local function add_host(h)
        h = lower(h)
        if h ~= "" and not seen[h] and #hosts < 6 then
            seen[h] = true
            hosts[#hosts + 1] = h
        end
    end
    if opts.domain and opts.domain ~= "" then add_host(opts.domain) end
    for _, h in ipairs(defaults) do add_host(h) end

    local rows = {}
    local stats = { rst_ch = 0, drp_ch = 0, rst_post = 0, drp_post = 0, partial_tls = 0, ip_block = 0, dpi_blocked_hosts = 0 }

    for _, h in ipairs(hosts) do
        local hr = run("curl -4 -sS -o /dev/null --connect-timeout 2 -m 3 -w " ..
            sh_quote("%{http_code}|%{time_connect}") .. " " .. sh_quote("http://" .. h .. "/"))
        local http_st, http_ms = classify_http_probe(hr and hr.rc or -1, hr and hr.stdout or "", hr and hr.stderr or "")
        local t12 = run_tls_curl(run, h, "--tlsv1.2 --tls-max 1.2")
        local t13 = run_tls_curl(run, h, "--tlsv1.3")
        local verdict = M.verdict_tls_row(http_st, t12.status, t13.status)

        for _, t in ipairs({ t12, t13 }) do
            if t.status == "RST_CH" then stats.rst_ch = stats.rst_ch + 1
            elseif t.status == "DRP_CH" then stats.drp_ch = stats.drp_ch + 1
            elseif t.status == "RST_POST" then stats.rst_post = stats.rst_post + 1
            elseif t.status == "DRP_POST" then stats.drp_post = stats.drp_post + 1
            end
        end
        if verdict == "PARTIAL_TLS" then stats.partial_tls = stats.partial_tls + 1 end
        if verdict == "IP_BLOCK" then stats.ip_block = stats.ip_block + 1 end
        if verdict == "DPI_RST_CH" or verdict == "DPI_DROP_CH" then
            stats.dpi_blocked_hosts = stats.dpi_blocked_hosts + 1
        end

        rows[#rows + 1] = {
            host = h,
            http = http_st,
            http_ms = http_ms,
            tls12 = t12.status,
            tls12_ms = t12.tls_ms,
            tls13 = t13.status,
            tls13_ms = t13.tls_ms,
            verdict = verdict,
        }
    end

    return { rows = rows, rst_stats = stats }
end

local function is_valid_ipv4(ip)
    local a, b, c, d = tostring(ip or ""):match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
    if not a then return false end
    local nums = { tonumber(a), tonumber(b), tonumber(c), tonumber(d) }
    for _, n in ipairs(nums) do
        if not n or n > 255 then return false end
    end
    return true
end

local function is_valid_ipv6(ip)
    local s = trim(ip)
    if s == "" or not s:find(":", 1, true) then return false end
    if s:find("[^0-9a-fA-F:]") then return false end
    return true
end

function M.is_suspicious_ip(ip, qtype)
    local s = lower(ip)
    if s == "" then return false end
    if qtype == "AAAA" then
        return s == "::" or s == "::1" or s:match("^fe80:") ~= nil or s:match("^fc") ~= nil or s:match("^fd") ~= nil
    end
    local a, b = s:match("^(%d+)%.(%d+)%.%d+%.%d+$")
    a, b = tonumber(a), tonumber(b)
    if not a or not b then return false end
    if s == "0.0.0.0" or a == 127 or a == 10 then return true end
    if a == 192 and b == 168 then return true end
    if a == 172 and b >= 16 and b <= 31 then return true end
    if a == 198 and (b == 18 or b == 19) then return true end -- Fake-IP RFC 2544
    return false
end

function M.parse_nslookup_ips(raw, qtype)
    if type(raw) ~= "string" or raw == "" then return {}, "EMPTY" end
    local ips, seen = {}, {}
    local in_answer = false
    for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
        line = line:gsub("\r$", "")
        if line:match("^Name:") then
            in_answer = true
        elseif in_answer then
            local val = line:match("^Address[^:]*:%s*(%S+)") or line:match("^%s*Address[^:]*:%s*(%S+)")
            if val then
                val = val:gsub("%%.*$", "")
                if qtype == "A" and is_valid_ipv4(val) and not seen[val] then
                    seen[val] = true
                    ips[#ips + 1] = val
                elseif qtype == "AAAA" and is_valid_ipv6(val) and not seen[val] then
                    seen[val] = true
                    ips[#ips + 1] = val
                end
            else
                -- BusyBox nslookup sometimes omits "Address N:" on subsequent lines or uses "has AAAA address"
                local alt4 = line:match("has address%s+(%d+%.%d+%.%d+%.%d+)")
                local alt6 = line:match("has IPv6 address%s+([0-9a-fA-F:]+)") or line:match("has AAAA address%s+([0-9a-fA-F:]+)")
                if qtype == "A" and alt4 and is_valid_ipv4(alt4) and not seen[alt4] then
                    seen[alt4] = true; ips[#ips + 1] = alt4
                elseif qtype == "AAAA" and alt6 and is_valid_ipv6(alt6) and not seen[alt6] then
                    seen[alt6] = true; ips[#ips + 1] = alt6
                end
            end
        end
    end
    if #ips > 0 then return ips, "OK" end
    local low = lower(raw)
    if low:find("nxdomain", 1, true) or low:find("can't find", 1, true) or low:find("no answer", 1, true) then
        return {}, "NO_RECORD"
    end
    return {}, "NO_RECORD"
end

function M.classify_dns_pair(sys_ips, sys_status, doh_ips, doh_status, qtype)
    local susp_cnt = 0
    for _, ip in ipairs(sys_ips or {}) do
        if M.is_suspicious_ip(ip, qtype) then susp_cnt = susp_cnt + 1 end
    end
    if #(sys_ips or {}) > 0 and susp_cnt == #sys_ips and #(doh_ips or {}) > 0 then
        return "SPOOF_SUSPECT"
    end
    if doh_status == "DOH_BLOCK" then
        return "DOH_BLOCK"
    end
    if sys_status == "SYSTEM_ERROR" then
        return "SYSTEM_ERROR"
    end
    if #(sys_ips or {}) == 0 and #(doh_ips or {}) == 0 then
        return "NO_RECORD"
    end
    if #(sys_ips or {}) == 0 or #(doh_ips or {}) == 0 then
        return "DIFFERENT_POOL"
    end
    local set = {}
    for _, ip in ipairs(doh_ips) do set[lower(ip)] = true end
    for _, ip in ipairs(sys_ips) do
        if set[lower(ip)] then return "OK" end
    end
    return "DIFFERENT_POOL"
end

local function query_doh(run, host, qtype, type_code)
    local providers = {
        "https://cloudflare-dns.com/dns-query?name=" .. host .. "&type=" .. tostring(type_code),
        "https://dns.google/resolve?name=" .. host .. "&type=" .. tostring(type_code),
    }
    for _, u in ipairs(providers) do
        local r = run("curl -4 -sS --connect-timeout 2 -m 4 -H " ..
            sh_quote("Accept: application/dns-json") .. " " .. sh_quote(u))
        if r and r.rc == 0 and type(r.stdout) == "string" and r.stdout ~= "" then
            local obj = parse_json(r.stdout)
            if obj and obj.Status ~= nil then
                local rcode = tonumber(obj.Status) or -1
                if rcode == 0 then
                    local ips, seen = {}, {}
                    for _, ans in ipairs(obj.Answer or {}) do
                        if tonumber(ans.type) == type_code and type(ans.data) == "string" then
                            local val = trim(ans.data)
                            local valid = (qtype == "A" and is_valid_ipv4(val)) or (qtype == "AAAA" and is_valid_ipv6(val))
                            if valid and not seen[val] then
                                seen[val] = true
                                ips[#ips + 1] = val
                            end
                        end
                    end
                    return ips, (#ips > 0 and "OK" or "NO_RECORD")
                elseif rcode == 3 then
                    return {}, "NO_RECORD"
                end
            else
                -- Fallback regex extraction if JSON module unavailable
                local ips, seen = {}, {}
                for val in r.stdout:gmatch('"data"%s*:%s*"([^"]+)"') do
                    local valid = (qtype == "A" and is_valid_ipv4(val)) or (qtype == "AAAA" and is_valid_ipv6(val))
                    if valid and not seen[val] then
                        seen[val] = true
                        ips[#ips + 1] = val
                    end
                end
                if #ips > 0 then return ips, "OK" end
                if r.stdout:find('"Status"%s*:%s*0') or r.stdout:find('"Status"%s*:%s*3') then
                    return {}, "NO_RECORD"
                end
            end
        end
    end
    return {}, "DOH_BLOCK"
end

function M.probe_dns_compare(opts)
    opts = opts or {}
    local run = opts.exec or default_exec
    local hosts, seen = {}, {}
    local function add_host(h)
        h = lower(h)
        if h ~= "" and not seen[h] and #hosts < 5 then
            seen[h] = true
            hosts[#hosts + 1] = h
        end
    end
    for _, h in ipairs({ "youtube.com", "googlevideo.com", "i.ytimg.com" }) do add_host(h) end
    if opts.ggc_host and opts.ggc_host ~= "" then add_host(opts.ggc_host) end
    if opts.domain and opts.domain ~= "" then add_host(opts.domain) end

    local rows = {}
    local sum = { ok = 0, different_pool = 0, spoof_suspect = 0, doh_block = 0, no_record = 0, ipv6_present = 0 }

    for _, h in ipairs(hosts) do
        for _, q in ipairs({ { name = "A", code = 1 }, { name = "AAAA", code = 28 } }) do
            local nres = run("nslookup -type=" .. q.name .. " " .. sh_quote(h))
            local sys_ips, sys_st = M.parse_nslookup_ips(nres and nres.stdout or "", q.name)
            if #sys_ips == 0 and nres and nres.rc ~= 0 and sys_st ~= "NO_RECORD" then
                sys_st = "SYSTEM_ERROR"
            end
            local doh_ips, doh_st = query_doh(run, h, q.name, q.code)
            local verdict = M.classify_dns_pair(sys_ips, sys_st, doh_ips, doh_st, q.name)

            if verdict == "OK" then sum.ok = sum.ok + 1
            elseif verdict == "DIFFERENT_POOL" then sum.different_pool = sum.different_pool + 1
            elseif verdict == "SPOOF_SUSPECT" then sum.spoof_suspect = sum.spoof_suspect + 1
            elseif verdict == "DOH_BLOCK" then sum.doh_block = sum.doh_block + 1
            elseif verdict == "NO_RECORD" then sum.no_record = sum.no_record + 1
            end
            if q.name == "AAAA" and (#sys_ips > 0 or #doh_ips > 0) then
                sum.ipv6_present = sum.ipv6_present + 1
            end

            rows[#rows + 1] = {
                host = h,
                type = q.name,
                system = sys_ips,
                doh = doh_ips,
                system_status = sys_st,
                doh_status = doh_st,
                status = verdict,
            }
        end
    end

    return { rows = rows, summary = sum }
end

function M.capture_context(exec_fn)
    local run = exec_fn or default_exec
    local r = run("ip -4 route show default 2>/dev/null; echo '|'; " ..
        "nft list tables 2>/dev/null | grep -E 'zapret2wizard|steer|podkop|singbox|xray|zeroblock|homeproxy|passwall|mihomo|pbr' | sort; echo '|'; " ..
        "uci -q get zapret2wizard.BlockcheckW_YouTube.script 2>/dev/null || true")
    if not r then return "" end
    return trim((r.stdout or ""):gsub("%s+", " "))
end

function M.build_summary(report)
    local recs = {}
    local overall = "OK"

    local dns_sum = (report.dns_compare and report.dns_compare.summary) or {}
    local tls_stats = (report.tls_matrix and report.tls_matrix.rst_stats) or {}
    local tcp16 = report.tcp16 or {}
    local yt = report.youtube_delivery or {}

    if report.context_stable == false then
        overall = "STALE_CONTEXT"
        recs[#recs + 1] = "Сетевой маршрут, VPN или стратегия изменились во время проверки — повторите диагностику после стабилизации сети."
    elseif (dns_sum.spoof_suspect or 0) > 0 then
        overall = "SPOOF_SUSPECT"
        recs[#recs + 1] = "Обнаружена возможная подмена DNS (приватный/нулевой IP в системном DNS при рабочем DoH). Включите встроенный DoH-мост или проверьте сторонние DNS-фильтры."
    elseif tcp16.status == "TCP16_DROP" then
        overall = "TCP16_DROP"
        recs[#recs + 1] = "Зафиксирован обрыв TCP-потока в окне 12–24 КБ (симптом ТСПУ 16–20 КБ). Для пресетов приоритетно используйте data-фазные стратегии (wssize_fixer, data_phase_shield, phantom_twin)."
    elseif (tls_stats.rst_post or 0) > 0 or (tls_stats.drp_post or 0) > 0 then
        overall = "DPI_POST_HS"
        recs[#recs + 1] = "TLS handshake проходит, но соединение обрывается на фазе передачи данных (RST_POST/DRP_POST). Используйте стратегии защиты data-фазы (phantom_twin, data_phase_shield, wssize_fixer)."
    elseif (tls_stats.dpi_blocked_hosts or 0) > 0 or yt.status == "DELIVERY_BLOCKED" then
        overall = "DPI_BLOCK"
        recs[#recs + 1] = "Обнаружен сброс/обрыв сразу после TLS ClientHello (RST_CH/DRP_CH). Запустите подбор стратегий для проблемного пресета."
    elseif yt.status == "DELIVERY_STALLS" or yt.status == "FALLBACK_STALLS" then
        overall = "DELIVERY_STALLS"
        recs[#recs + 1] = "Видеопоток YouTube (GGC) проходит, но зафиксированы паузы >= 500 мс («залипание»). Запустите «Поиск мёртвых GGC» или переберите стратегии YouTube в режиме Circular/Best."
    elseif yt.status == "DELIVERY_SLOW" or yt.status == "FALLBACK_SLOW" then
        overall = "DELIVERY_SLOW"
        recs[#recs + 1] = "Скорость видеопотока YouTube ниже 2 Мбит/с. Проверьте GGC-кластер («Мёртвые GGC») и наличие data-фазной стратегии (wssize_fixer / phantom_twin)."
    elseif (tls_stats.partial_tls or 0) > 0 then
        overall = "PARTIAL_TLS"
        recs[#recs + 1] = "Частичная фильтрация TLS (работает только TLS 1.2 или только TLS 1.3). Подберите стратегию с нарезкой больших PQ/Kyber ClientHello."
    end

    if (dns_sum.doh_block or 0) > 0 then
        recs[#recs + 1] = "Системные публичные DoH-резолверы (Cloudflare/Google) недоступны напрямую — убедитесь, что встроенный DoH-мост работает через прокси/обход."
    end
    if #recs == 0 then
        recs[#recs + 1] = "Аномалий DPI и залипаний видеопотока не выявлено — канал и доставка YouTube работают штатно."
    end

    return overall, recs
end

function M.run_full(opts)
    opts = opts or {}
    local run = opts.exec or default_exec
    local ctx_fn = opts.capture_context or M.capture_context
    local ctx_start = ctx_fn(run)

    local yt = nil
    local ggc_host = ""
    local tcp16_url = opts.tcp16_url
    if not opts.no_video then
        yt = M.probe_youtube_delivery(opts)
        ggc_host = yt.ggc_host or ""
        if yt.test_url and yt.test_url ~= "" and (yt.stream_mode == "videoplayback" or yt.test_url:find("base%.js")) then
            tcp16_url = tcp16_url or yt.test_url
        end
    else
        local ggc = M.discover_ggc_cluster(run)
        ggc_host = ggc.host or ""
    end

    local tcp16 = M.probe_tcp16({
        stream_exec = opts.stream_exec,
        clock_ms = opts.clock_ms,
        url = tcp16_url,
        domain = opts.domain,
    })

    local tls_matrix = M.probe_tls_matrix({
        exec = run,
        ggc_host = ggc_host,
        domain = opts.domain,
    })

    local dns_compare = M.probe_dns_compare({
        exec = run,
        ggc_host = ggc_host,
        domain = opts.domain,
    })

    local ctx_end = ctx_fn(run)
    local ctx_stable = true
    if ctx_start ~= "" and ctx_end ~= "" and ctx_start ~= ctx_end then
        ctx_stable = false
    end

    local report = {
        ok = true,
        checked_at = os.time(),
        context_stable = ctx_stable,
        youtube_delivery = yt,
        tcp16 = tcp16,
        tls_matrix = tls_matrix,
        dns_compare = dns_compare,
    }
    local overall, recs = M.build_summary(report)
    report.overall_status = overall
    report.recommendations = recs
    return report
end

local is_cli = (arg and arg[0] and tostring(arg[0]):find("dpi_diagnostics.lua", 1, true) ~= nil)
    or (os.getenv("BCW_DPI_DIAG_CLI") == "1")

if is_cli then
    local mode = (arg and arg[1]) or "full"
    local dom = (arg and arg[2]) or ""
    if mode == "yt_delivery" then
        print(M.to_json(M.probe_youtube_delivery({ domain = dom })))
    elseif mode == "tcp16" then
        print(M.to_json({ ok = true, checked_at = os.time(), tcp16 = M.probe_tcp16({ domain = dom }) }))
    elseif mode == "tls_matrix" then
        print(M.to_json({ ok = true, checked_at = os.time(), tls_matrix = M.probe_tls_matrix({ domain = dom }) }))
    elseif mode == "dns" then
        print(M.to_json({ ok = true, checked_at = os.time(), dns_compare = M.probe_dns_compare({ domain = dom }) }))
    elseif mode == "full_novideo" then
        print(M.to_json(M.run_full({ domain = dom, no_video = true })))
    else
        print(M.to_json(M.run_full({ domain = dom })))
    end
end

return M
