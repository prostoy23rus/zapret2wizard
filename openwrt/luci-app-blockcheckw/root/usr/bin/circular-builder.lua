#!/usr/bin/lua
-- Zapret2 Circular Strategy Assembler for OpenWrt (Lua 5.1+)
-- Autonomous Orthogonal Engine based on Geneva CCS'19, zapret2, and b4 specs

local ok_j, json = pcall(require, "luci.jsonc")
if not ok_j then
    local ok_dk, dk = pcall(require, "dkjson")
    if ok_dk and type(dk) == "table" and type(dk.decode) == "function" then
        json = { parse = function(s) local v = dk.decode(s); return v end }
    else
        json = { parse = function() return nil end }
    end
end

local function classify(strat)
    strat = strat:lower()
    if strat:find("poly_rotor") then
        return "wizard_poly"
    elseif strat:find("tls_rec_poison") then
        return "wizard_recpoison"
    elseif strat:find("temporal_choke") then
        return "wizard_temporal"
    elseif strat:find("phantom_twin") then
        return "wizard_phantom"
    elseif strat:find("sni_shadow_overlap") then
        return "wizard_shadow"
    elseif strat:find("data_phase_shield") then
        return "wizard_shield"
    elseif strat:find("tls_client_hello_clone") then
        return "clone"
    elseif strat:find("send:repeats=") then
        return "send_echo"
    elseif strat:find("badsum:pos=2:nodrop") then
        return "data_badsum"
    elseif strat:find("wssize") then
        return "wssize"
    elseif strat:find("hostfakesplit") or strat:find("hostfake") then
        return "hostfake"
    elseif strat:find("pos=8,12") or strat:find("pos=1,8,12") or strat:find("8,12") then
        return "geneva"
    elseif strat:find("seqovl") then
        return "seqovl"
    elseif strat:find("tcp_md5") then
        return "tcp_md5"
    elseif strat:find("autottl") or strat:find("ip_autottl") then
        return "autottl"
    elseif strat:find("multidisorder") or strat:find("fakeddisorder") then
        return "multidisorder"
    elseif strat:find("fake:") or strat:find("badsum") or strat:find("tls_client_hello_clone") then
        return "fake"
    elseif strat:find("oob:") or strat:find("urp=") then
        return "oob"
    elseif strat:find("syndata") then
        return "syndata"
    elseif strat:find("ipfrag") then
        return "ipfrag"
    elseif strat:find("multisplit") or strat:find("fakedsplit") then
        return "multisplit"
    else
        return "other"
    end
end

local function strategy_needs_all(s)
    local low = tostring(s or ""):lower()
    if low:find("%-%-payload=all") then return true end
    if low:find("data_phase_shield", 1, true) then return true end
    if low:find("phantom_twin", 1, true) and not low:find("sabr_split=0", 1, true) then return true end
    if low:find("badsum:pos=2:nodrop", 1, true) then return true end
    return false
end

local function clean_strategy(line)
    if not line or line == "" or line:sub(1,1) == "#" or line:sub(1,1) == "*" then return nil, false end
    local nfqws_idx = line:find(" : nfqws2 ")
    if nfqws_idx then
        line = line:sub(nfqws_idx + 10)
    elseif line:sub(1, 7) == "nfqws2 " then
        line = line:sub(8)
    end
    local needs_all = strategy_needs_all(line)
    -- Must contain --lua-desync or valid desync args
    if not line:find("lua%-desync") and not line:find("multisplit") and not line:find("multidisorder") and not line:find("fake") and not line:find("oob") and not line:find("tcp_md5") and not line:find("autottl") then
        return nil, false
    end
    -- strip headers if attached anywhere in line
    line = line:gsub("%-%-payload=[^%s]+%s*", "")
    line = line:gsub("%-%-out%-range=[^%s]+%s*", "")
    line = line:gsub("%-%-in%-range=[^%s]+%s*", "")
    line = line:gsub("^%s*(.-)%s*$", "%1")
    if line == "" then return nil, false end
    return line, needs_all
end

local function parse_strategies(file_path)
    local f = io.open(file_path, "r")
    if not f then return {}, {} end
    local content = f:read("*a")
    f:close()

    local strats = {}
    local seen_strats = {}
    local payload_map = {}
    -- Try JSON first
    local parsed = json.parse(content)
    if parsed and type(parsed) == "table" then
        if type(parsed.strategies) == "table" then
            for _, item in ipairs(parsed.strategies) do
                local s = (type(item) == "table" and item.args) or (type(item) == "string" and item)
                if s then
                    local c, needs_all = clean_strategy(s)
                    if c and not seen_strats[c] then
                        seen_strats[c] = true
                        if needs_all then payload_map[c] = "all" end
                        table.insert(strats, c)
                    end
                end
            end
        elseif type(parsed.protocols) == "table" then
            for _, p in ipairs(parsed.protocols) do
                if type(p.strategies) == "table" then
                    for _, s in ipairs(p.strategies) do
                        local c, needs_all = clean_strategy(s)
                        if c and not seen_strats[c] then
                            seen_strats[c] = true
                            if needs_all then payload_map[c] = "all" end
                            table.insert(strats, c)
                        end
                    end
                end
            end
        end
        if #strats > 0 then return strats, payload_map end
    end

    -- Plain text lines
    for line in content:gmatch("[^\r\n]+") do
        local c, needs_all = clean_strategy(line)
        if c and not seen_strats[c] then
            seen_strats[c] = true
            if needs_all then payload_map[c] = "all" end
            table.insert(strats, c)
        end
    end
    return strats, payload_map
end

local function is_usable_for_target(strat, is_discord)
    local low = strat:lower()
    if not is_discord and (low:find("udplen") or low:find("stun") or low:find("discord")) then
        return false
    end
    if is_discord then
        if low:find("wssize") then
            return false
        end
        if low:find("data_phase_shield") and not low:find("wsize=0") then
            return false
        end
    end
    return true
end

local function select_orthogonal(strategies, max_count, target)
    max_count = max_count or 3
    local tlow = target and target:lower() or ""
    local is_discord = (tlow:find("discord") ~= nil)
    local is_youtube = (tlow:find("youtube") ~= nil or tlow:find("googlevideo") ~= nil)
    local selected = {}
    local used_fams = {}

    local ordered = {}
    for idx, s in ipairs(strategies) do
        if is_usable_for_target(s, is_discord) then
            local fam = classify(s)
            local slow = s:lower()
            local prio = 50
            if is_youtube then
                -- Empirically on Rostelecom/TSPU: hostfake/seqovl pass www.youtube.com
                -- but fail on local/foreign GGC; temporal_choke stalls ServerHello silently.
                -- Put wizard_phantom (Phantom Twin) / fake+multidisorder / wizard_shadow /
                -- wizard_shield first and lower wssize (+220ms Delayed-ACK penalty) to fallback.
                if fam == "wizard_phantom" then prio = 1
                elseif fam == "multidisorder" and (slow:find("fake:", 1, true) or slow:find("badsum", 1, true)) then prio = 2
                elseif fam == "wizard_shadow" then prio = 3
                elseif fam == "wizard_shield" then prio = 4
                elseif fam == "wssize" then prio = 5
                elseif fam == "multidisorder" then prio = 6
                elseif fam == "fake" then prio = 8
                elseif fam == "wizard_temporal" then prio = 95
                elseif fam == "hostfake" or fam == "seqovl" then prio = 90
                end
            end
            ordered[#ordered + 1] = { s = s, fam = fam, prio = prio, idx = idx }
        end
    end
    if is_youtube then
        table.sort(ordered, function(a, b)
            if a.prio ~= b.prio then return a.prio < b.prio end
            return a.idx < b.idx
        end)
    end

    -- Порядок берём из отчёта сканера (с приоритетом GGC-устойчивых приёмов для YouTube).
    -- По одной технике на семейство — три варианта одного приёма не
    -- добавят шансов, когда DPI меняет правило.
    for _, item in ipairs(ordered) do
        if not used_fams[item.fam] then
            used_fams[item.fam] = true
            table.insert(selected, item.s)
            if #selected >= max_count then break end
        end
    end
    return selected
end

local function node_cluster_key(node)
    local low = tostring(node or ""):lower()
    return low:match("(sn%-[%w%-]+)") or low
end

local function select_greedy_multinode(parsed, max_count, target)
    max_count = max_count or 3
    local is_discord = (target and target:lower():find("discord") ~= nil)
    local nodes = {}
    for _, n in ipairs(parsed.nodes or {}) do
        if type(n) == "string" and n ~= "" then
            nodes[#nodes + 1] = n
        end
    end

    local cands, seen_args, payload_map = {}, {}, {}
    for _, item in ipairs(parsed.candidates or {}) do
        if type(item) == "table" then
            local raw = item.args or item.strategy or ""
            local c, needs_all = clean_strategy(raw)
            if c and not seen_args[c] and is_usable_for_target(c, is_discord) then
                seen_args[c] = true
                if needs_all then payload_map[c] = "all" end
                cands[#cands + 1] = {
                    args = c,
                    fam = classify(c),
                    results = (type(item.results) == "table") and item.results or {},
                }
            end
        end
    end
    if #cands == 0 then return {}, 0, payload_map end

    -- Exclude open/soft nodes where >=50% candidates achieve 100%, keeping hard GGC clusters.
    local hard_nodes = {}
    for _, n in ipairs(nodes) do
        local pass100 = 0
        for _, c in ipairs(cands) do
            if (tonumber(c.results[n]) or 0) >= 100 then
                pass100 = pass100 + 1
            end
        end
        if not (#cands >= 2 and pass100 * 2 >= #cands) then
            hard_nodes[#hard_nodes + 1] = n
        end
    end
    if #hard_nodes == 0 then hard_nodes = nodes end

    local covered, used_idx, used_fams, selected = {}, {}, {}, {}
    while #selected < max_count do
        local best_i, best_gain, best_new_fam, best_sum = nil, 0, -1, -1
        for i, c in ipairs(cands) do
            if not used_idx[i] then
                local gain, sum = 0, 0
                for _, n in ipairs(hard_nodes) do
                    local sc = tonumber(c.results[n]) or 0
                    sum = sum + sc
                    if not covered[n] and sc >= 80 then
                        gain = gain + 1
                    end
                end
                local new_fam = used_fams[c.fam] and 0 or 1
                if gain > 0 and (
                    gain > best_gain
                    or (gain == best_gain and new_fam > best_new_fam)
                    or (gain == best_gain and new_fam == best_new_fam and sum > best_sum)
                ) then
                    best_i, best_gain, best_new_fam, best_sum = i, gain, new_fam, sum
                end
            end
        end
        if not best_i then break end
        used_idx[best_i] = true
        local chosen = cands[best_i]
        used_fams[chosen.fam] = true
        selected[#selected + 1] = chosen.args
        for _, n in ipairs(hard_nodes) do
            if (tonumber(chosen.results[n]) or 0) >= 80 then
                covered[n] = true
            end
        end
    end

    if #selected == 0 then
        local best_i, best_sum = 1, -1
        for i, c in ipairs(cands) do
            local sum = 0
            for _, n in ipairs(hard_nodes) do
                sum = sum + (tonumber(c.results[n]) or 0)
            end
            if sum > best_sum then best_i, best_sum = i, sum end
        end
        selected[1] = cands[best_i].args
        for _, n in ipairs(hard_nodes) do
            if (tonumber(cands[best_i].results[n]) or 0) >= 80 then
                covered[n] = true
            end
        end
    end

    local clusters, covered_clusters = {}, 0
    for _, n in ipairs(hard_nodes) do
        if covered[n] then
            local ck = node_cluster_key(n)
            if not clusters[ck] then
                clusters[ck] = true
                covered_clusters = covered_clusters + 1
            end
        end
    end
    return selected, covered_clusters, payload_map
end

local function strip_tags(token)
    token = token:gsub(":strategy=[0-9]+", "")
    token = token:gsub(":final", "")
    return token
end

local function build_circular(strategies, fails, maxtime, mode, payload, nld, payload_map, target, exact_mode)
    fails = fails or 2
    maxtime = maxtime or 15
    payload = payload or "tls_client_hello"
    nld = (nld == 3) and 3 or 2
    local tlow = tostring(target or ""):lower()
    local is_youtube = (tlow:find("youtube") ~= nil or tlow:find("googlevideo") ~= nil)
    local retrans = (is_youtube and not exact_mode) and 2 or 3
    if is_youtube and not exact_mode then
        if fails > 2 then fails = 2 end
        if maxtime < 30 then maxtime = 30 end
    end
    local is_final = (mode == "final" or mode == true)
    if mode == "rotor" then
        fails = 1
        maxtime = 30
        retrans = 2
    end
    local has_wssize_fixer = false
    for _, strat in ipairs(strategies) do
        if tostring(strat or ""):lower():find("wssize_fixer", 1, true) then
            has_wssize_fixer = true
            break
        end
    end
    local lines = {
        -- Отсекаем хвост потока: детектор успеха живёт до s32768 + 1 пакет.
        -- Исключение: wssize_fixer обязан получать все исходящие пакеты до конца TCP
        -- для компенсации th_win на всём скачивании (--out-range=a).
        has_wssize_fixer and "--out-range=a" or "--out-range=-s34228",
        -- Входящие нужны только самому circular (RST/редирект и inseq).
        -- В обычном режиме retrans=3 (одиночная потеря в Wi-Fi не считается блокировкой),
        -- в режиме rotor (TSPU 3.0 анти-адаптив) — fails=1:time=30:retrans=2.
        -- nld=2/3 — уровень домена для разделения ротации по узлам (*.googlevideo.com).
        string.format("--in-range=-s5556 --lua-desync=circular:fails=%d:time=%d:retrans=%d:nld=%d:reset", fails, maxtime, retrans, nld),
        "--in-range=x",
        -- --payload ПОСЛЕ circular: сам оркестратор видит все протоколы и
        -- общее состояние хоста, а фильтр пейлоада действует только на стратегии.
        "--payload=" .. payload
    }
    local cur_payload = payload

    local function token_needs_all(clean_tok)
        local low = tostring(clean_tok or ""):lower()
        if low:find("^wssize") then return true end
        if low:find("^data_phase_shield") then return true end
        if low:find("^phantom_twin") and not low:find("sabr_split=0", 1, true) then return true end
        if low:find("badsum:pos=2:nodrop", 1, true) then return true end
        return false
    end

    for i, strat in ipairs(strategies) do
        local tag = ":strategy=" .. i
        if i == #strategies and is_final then
            tag = tag .. ":final"
        end

        -- Одна стратегия может состоять из нескольких desync-действий;
        -- сохраняем --payload=all только для конкретных токенов data-фазы
        -- (data_phase_shield / phantom_twin / badsum:pos=2:nodrop / wssize),
        -- не давая ему утекать на следующий multidisorder.
        if strat:find("%-%-lua%-desync=") then
            for token in strat:gmatch("%-%-lua%-desync=([^%s]+)") do
                local clean_tok = strip_tags(token)
                local tok_payload = token_needs_all(clean_tok) and "all" or payload
                if tok_payload ~= cur_payload then
                    table.insert(lines, "--payload=" .. tok_payload)
                    cur_payload = tok_payload
                end
                table.insert(lines, "--lua-desync=" .. clean_tok .. tag)
            end
        else
            local clean_tok = strip_tags(strat)
            local tok_payload = token_needs_all(clean_tok) and "all" or payload
            if tok_payload ~= cur_payload then
                table.insert(lines, "--payload=" .. tok_payload)
                cur_payload = tok_payload
            end
            table.insert(lines, "--lua-desync=" .. clean_tok .. tag)
        end
    end

    return table.concat(lines, "\n")
end

-- CLI Runner
local input_file = arg[1]
local fails = tonumber(arg[2]) or 2
local maxtime = tonumber(arg[3]) or 15
local max_count = tonumber(arg[4]) or 3
local circ_mode = arg[5] or "loop"
local payload = arg[6] or "tls_client_hello"
local target = arg[7] or ""
local nld = tonumber(arg[8]) or 2
local exact_mode = (arg[9] == "exact")

if not input_file then
    io.stderr:write("Usage: lua circular-builder.lua <input_file> [fails] [maxtime] [count] [final|loop|rotor] [payload] [target] [nld] [exact]\n")
    os.exit(1)
end

local f_raw = io.open(input_file, "r")
if not f_raw then
    io.stderr:write("Error: cannot read " .. input_file .. "\n")
    os.exit(2)
end
local raw_content = f_raw:read("*a")
f_raw:close()

local parsed_json = json.parse(raw_content)
local diverse, payload_map
if type(parsed_json) == "table" and type(parsed_json.nodes) == "table" and type(parsed_json.candidates) == "table" then
    local covered_clusters
    diverse, covered_clusters, payload_map = select_greedy_multinode(parsed_json, max_count, target)
    if #diverse == 0 then
        io.stderr:write("Error: no strategies found in " .. input_file .. "\n")
        os.exit(2)
    end
    if covered_clusters >= 2 and nld < 3 then
        nld = 3
    end
else
    local strats, parsed_map = parse_strategies(input_file)
    payload_map = parsed_map
    if #strats == 0 then
        io.stderr:write("Error: no strategies found in " .. input_file .. "\n")
        os.exit(2)
    end
    if exact_mode then
        diverse = {}
        local seen_exact = {}
        for _, s in ipairs(strats) do
            if not seen_exact[s] then
                seen_exact[s] = true
                diverse[#diverse + 1] = s
                if #diverse >= max_count then break end
            end
        end
    else
        diverse = select_orthogonal(strats, max_count, target)
    end
end
local script = build_circular(diverse, fails, maxtime, circ_mode, payload, nld, payload_map, target, exact_mode)

print(script)
