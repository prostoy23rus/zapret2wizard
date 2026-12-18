-- Zapret2Wizard Custom DPI Engine (Stage 1 + Stage 2)
-- Compatible with Lua 5.1 / LuaJIT / Lua 5.4 (no '//' or '&'/'|' operators).
-- Safe for all OpenWrt targets: preserves TCP stream length and real TLS bytes.

WIZ_RU_SNI_POOL = {
	"vk.com",
	"gosuslugi.ru",
	"sberbank.ru",
	"yandex.ru",
	"ozon.ru",
	"wildberries.ru",
	"avito.ru",
	"mail.ru",
	"tbank.ru",
	"rzd.ru",
	"nalog.gov.ru",
	"mos.ru",
	"rutube.ru",
	"kinopoisk.ru",
	"dzen.ru",
	"t2.ru",
}

WIZ_POLY_STATE = WIZ_POLY_STATE or { order = {}, map = {} }
WIZ_GGC_STALL_IPS = WIZ_GGC_STALL_IPS or { order = {}, map = {} }
WIZ_PT_CLEAN_IPS = WIZ_PT_CLEAN_IPS or { order = {}, map = {} }

local function wiz_clamp(v, lo, hi, def)
	local n = tonumber(v)
	if not n then return def end
	n = math.floor(n)
	if n < lo then return lo end
	if n > hi then return hi end
	return n
end

local function wiz_opts_orig(desync)
	return {
		rawsend = rawsend_opts_base(desync),
		reconstruct = {},
		ipfrag = {},
		ipid = desync.arg,
		fooling = { tcp_ts_up = desync.arg.tcp_ts_up },
	}
end

local function wiz_has_fooling(arg)
	if not arg then return false end
	return (arg.badsum ~= nil and arg.badsum ~= false)
		or (arg.tcp_md5 ~= nil and arg.tcp_md5 ~= false)
		or (arg.tcp_ts ~= nil and arg.tcp_ts ~= false)
		or (arg.tcp_seq ~= nil and arg.tcp_seq ~= false)
		or (arg.tcp_ack ~= nil and arg.tcp_ack ~= false)
		or (arg.tcp_flags_set ~= nil)
		or (arg.tcp_flags_unset ~= nil)
		or (arg.ip_ttl ~= nil)
		or (arg.ip6_ttl ~= nil)
		or (arg.ip_autottl ~= nil)
		or (arg.ip6_autottl ~= nil)
end

local function wiz_opts_fake(desync)
	return {
		rawsend = rawsend_opts(desync),
		reconstruct = reconstruct_opts(desync),
		ipfrag = {},
		ipid = desync.arg,
		fooling = desync.arg,
	}
end

local function wiz_pick_host(desync, seed)
	if desync and desync.arg and desync.arg.host and desync.arg.host ~= "" then
		return desync.arg.host
	end
	local n = #WIZ_RU_SNI_POOL
	local idx = ((tonumber(seed) or math.random(1, n)) % n) + 1
	return WIZ_RU_SNI_POOL[idx]
end

local function wiz_exact_sni(len, seed, explicit_host)
	len = tonumber(len) or 12
	if len < 1 then return "" end
	if explicit_host and explicit_host ~= "" and (#explicit_host == len or #explicit_host + 2 <= len) then
		return genhost(len, explicit_host)
	end
	local n = #WIZ_RU_SNI_POOL
	local start = ((tonumber(seed) or 1) % n) + 1
	for off = 0, n - 1 do
		local idx = ((start - 1 + off) % n) + 1
		local tpl = WIZ_RU_SNI_POOL[idx]
		if #tpl == len or #tpl + 2 <= len then
			return genhost(len, tpl)
		end
	end
	return genhost(len, nil)
end

local function wiz_lru_get(key)
	local st = WIZ_POLY_STATE.map[key]
	if st then return st end
	st = { branch = 0, hits = 0 }
	if #WIZ_POLY_STATE.order >= 256 then
		local oldest = table.remove(WIZ_POLY_STATE.order, 1)
		if oldest then WIZ_POLY_STATE.map[oldest] = nil end
	end
	table.insert(WIZ_POLY_STATE.order, key)
	WIZ_POLY_STATE.map[key] = st
	return st
end

local function wiz_ggc_ip_get(ip)
	if not ip or ip == "" then return nil end
	local rec = WIZ_GGC_STALL_IPS.map[ip]
	if rec then return rec end
	rec = { fails = 0, banned_until = 0, last_fail = 0 }
	if #WIZ_GGC_STALL_IPS.order >= 256 then
		local oldest = table.remove(WIZ_GGC_STALL_IPS.order, 1)
		if oldest then WIZ_GGC_STALL_IPS.map[oldest] = nil end
	end
	table.insert(WIZ_GGC_STALL_IPS.order, ip)
	WIZ_GGC_STALL_IPS.map[ip] = rec
	return rec
end

local function wiz_estimate_hops(desync)
	local ttl = desync and desync.track and tonumber(desync.track.incoming_ttl) or nil
	if not ttl then return nil end
	if ttl > 223 then
		return 255 - ttl
	elseif ttl > 96 and ttl <= 128 then
		return 128 - ttl
	elseif ttl > 32 and ttl <= 64 then
		return 64 - ttl
	end
	return nil
end

local function wiz_pt_clean_get(ip)
	if not ip or ip == "" then return nil end
	return WIZ_PT_CLEAN_IPS.map[ip]
end

local function wiz_pt_clean_mark(ip, ttl_sec)
	if not ip or ip == "" then return nil end
	local rec = WIZ_PT_CLEAN_IPS.map[ip]
	if not rec then
		rec = { clean_until = 0 }
		if #WIZ_PT_CLEAN_IPS.order >= 256 then
			local oldest = table.remove(WIZ_PT_CLEAN_IPS.order, 1)
			if oldest then WIZ_PT_CLEAN_IPS.map[oldest] = nil end
		end
		table.insert(WIZ_PT_CLEAN_IPS.order, ip)
		WIZ_PT_CLEAN_IPS.map[ip] = rec
	end
	rec.clean_until = os.time() + (tonumber(ttl_sec) or 300)
	return rec
end

local function wiz_is_ggc_host(host)
	if not host or host == "" then return false end
	local low = string.lower(tostring(host))
	return (low:find("googlevideo.com", 1, true) ~= nil)
		or (low:find(".c.youtube.com", 1, true) ~= nil)
end

local function wiz_send_client_rst(desync)
	if not desync or not desync.dis or not desync.dis.tcp then return false end
	if type(deepcopy) ~= "function" or type(dis_reverse) ~= "function" or type(rawsend_dissect) ~= "function" then
		return false
	end
	local sent = false
	-- In postrouting SNAT mode (ifout=wan, ifin=nil), ip_src is already router WAN IP.
	-- Only send client-side RST when we have an incoming interface/pre-NAT path;
	-- always send server-side RST via ifout to clear stalled upstream sockets cleanly.
	if desync.ifin and desync.ifin ~= "" and desync.ifin ~= 0 then
		local dis = deepcopy(desync.dis)
		dis.payload = nil
		dis_reverse(dis)
		dis.tcp.th_flags = TH_RST or 4
		local rtcp = desync.track and desync.track.pos and desync.track.pos.reverse and desync.track.pos.reverse.tcp
		dis.tcp.th_win = (rtcp and rtcp.winsize) or 64
		dis.tcp.options = nil
		if dis.ip6 then
			local rev6 = desync.track and desync.track.pos and desync.track.pos.reverse and desync.track.pos.reverse.ip6_flow
			dis.ip6.ip6_flow = rev6 or 0x60000000
		end
		if b_debug then DLOG("ggc_stall_guard: sending local RST to break stalled GGC flow") end
		rawsend_dissect(dis, { ifout = desync.ifin })
		sent = true
	end
	if desync.ifout and desync.ifout ~= "" and desync.ifout ~= 0 then
		local sdis = deepcopy(desync.dis)
		sdis.payload = nil
		sdis.tcp.th_flags = TH_RST or 4
		sdis.tcp.options = nil
		rawsend_dissect(sdis, { ifout = desync.ifout })
		sent = true
	end
	return sent
end

local function wiz_shallow_copy_desync(desync, new_arg)
	local copy = {}
	for k, v in pairs(desync) do
		copy[k] = v
	end
	copy.arg = new_arg
	return copy
end

local function wiz_track_state(desync)
	if not desync.track then return nil end
	if type(desync.track.lua_state) ~= "table" then
		desync.track.lua_state = {}
	end
	return desync.track.lua_state
end

-- Global timer callback used by temporal_choke
function wizard_delayed_send(name, d)
	if d and d.dis then
		rawsend_dissect_ipfrag(d.dis, d.opts)
	end
end

-- 1. Temporal DPI Reassembly Choke (Stage 1)
-- Sends tail first so fast-path DPI faces an out-of-order hole, optionally injects
-- a fooled decoy, and releases the head after a bounded millisecond delay.
-- args: pos=<posmarker> (def "midsld"), delay=<5..80> (def 22), decoy=<0|1>, host, nodrop
function temporal_choke(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		if replay_first(desync) then
			local spos = desync.arg.pos or "midsld"
			local split_pos = resolve_pos(data, desync.l7payload, spos)
			if not split_pos or split_pos <= 1 or split_pos > #data then
				split_pos = math.floor(#data / 2) + 1
			end
			if split_pos > 1 and split_pos <= #data then
				local opts_orig = wiz_opts_orig(desync)
				local opts_fake = wiz_opts_fake(desync)
				local head = string.sub(data, 1, split_pos - 1)
				local tail = string.sub(data, split_pos)
				local delay_ms = wiz_clamp(desync.arg.delay, 5, 80, 22)

				if b_debug then
					DLOG("temporal_choke: split=" .. (split_pos - 1) .. " delay=" .. delay_ms .. "ms len=" .. #data)
				end

				if not rawsend_payload_segmented(desync, tail, split_pos - 1, opts_orig) then
					return VERDICT_PASS
				end

				if tostring(desync.arg.decoy or "0") == "1" and wiz_has_fooling(desync.arg) then
					local decoy_host = wiz_pick_host(desync, (desync.dis.tcp.th_sport or 1) + #data)
					local decoy
					if #head >= 12 then
						decoy = head:sub(1, 5) .. genhost(#head - 5, decoy_host)
					else
						decoy = string.rep("\x00", #head)
					end
					if #decoy == #head then
						rawsend_payload_segmented(desync, decoy, 0, opts_fake)
					end
				end

				local timer_ok = false
				if type(timer_set) == "function" and #head <= 1400 then
					local head_dis = deepcopy(desync.dis)
					head_dis.payload = head
					apply_ip_id(desync, head_dis, opts_orig.ipid, "none")
					local tname = desync_timer_name(desync) .. "_whead"
					timer_set(tname, "wizard_delayed_send", delay_ms, true, { dis = head_dis, opts = opts_orig })
					timer_ok = true
				end
				if not timer_ok then
					if not rawsend_payload_segmented(desync, head, 0, opts_orig) then
						return VERDICT_PASS
					end
				end

				replay_drop_set(desync)
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end

-- 2. Shadow SNI Overlap (Stage 1)
-- Preserves full browser TLS 1.3 JA3/JA4 bytes in a fooled shadow segment carrying a
-- whitelisted RU SNI that overlaps the real SNI region (split in reverse order).
-- args: host, split=<posmarker> (def "midsld"), overlap=<4..64> (def 16), repeats=<1..4> (def 1), nodrop
function sni_shadow_overlap(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		if replay_first(desync) then
			local hr = resolve_range(data, desync.l7payload, "host,endhost-1", true)
			if hr and hr[1] > 1 and hr[2] >= hr[1] and hr[2] <= #data then
				local h1, h2 = hr[1], hr[2]
				local opts_orig = wiz_opts_orig(desync)
				local opts_fake = wiz_opts_fake(desync)
				local ovl = wiz_clamp(desync.arg.overlap, 4, 64, 16)
				local rep = wiz_clamp(desync.arg.repeats, 1, 4, 1)
				local tail_end = math.min(#data, h2 + ovl)
				local decoy_host = wiz_pick_host(desync, (desync.dis.tcp.th_sport or 7) + h1)
				local fake_host = genhost(h2 - h1 + 1, decoy_host)
				local shadow = string.sub(data, 1, h1 - 1) .. fake_host .. string.sub(data, h2 + 1, tail_end)

				local mid = resolve_pos(data, desync.l7payload, desync.arg.split or "midsld")
				if not mid or mid <= h1 or mid > h2 then
					mid = math.floor((h1 + h2 + 1) / 2)
					if mid <= h1 then mid = h1 + 1 end
					if mid > h2 then mid = h2 end
				end

				if b_debug then
					DLOG("sni_shadow_overlap: host=" .. (h1 - 1) .. "-" .. (h2 - 1) .. " mid=" .. (mid - 1) .. " decoy=" .. decoy_host)
				end

				for _ = 1, rep do
					if not rawsend_payload_segmented(desync, shadow, 0, opts_fake) then
						return VERDICT_PASS
					end
				end

				if h2 < #data then
					if not rawsend_payload_segmented(desync, string.sub(data, h2 + 1), h2, opts_orig) then
						return VERDICT_PASS
					end
				end
				if mid <= h2 then
					if not rawsend_payload_segmented(desync, string.sub(data, mid, h2), mid - 1, opts_orig) then
						return VERDICT_PASS
					end
				end
				if not rawsend_payload_segmented(desync, string.sub(data, 1, mid - 1), 0, opts_orig) then
					return VERDICT_PASS
				end

				replay_drop_set(desync)
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end

-- 3. Post-Handshake Data-Phase Shield (Stage 1)
-- Applies tiny wsize before ClientHello (unless wsize=0), lets ClientHello flow to the
-- handshake strategy, then splits only the first N post-handshake packets and detaches
-- cleanly so bulk throughput is unaffected.
-- args: wsize (def 1), scale (def 6), data_pkts=<1..10> (def 4), split=<1..32> (def 2), decoy=<0|1> (def 1), nodrop
function data_phase_shield(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	if not direction_check(desync) then return end

	local st = wiz_track_state(desync)
	local ch_seen = st and st.wiz_ch_seen or false
	local verdict = VERDICT_PASS

	local wsize_val = tonumber(desync.arg.wsize)
	if wsize_val == nil then wsize_val = 1 end
	local scale_val = wiz_clamp(desync.arg.scale, 0, 14, 6)
	if not ch_seen and wsize_val > 0 and type(wsize_rewrite) == "function" then
		if wsize_rewrite(desync.dis, { wsize = wsize_val, scale = scale_val }) then
			verdict = VERDICT_MODIFY
		end
	end

	if desync.l7payload == "tls_client_hello" then
		if st then st.wiz_ch_seen = true end
		return verdict
	end

	if not ch_seen then
		return verdict
	end

	local max_pkts = wiz_clamp(desync.arg.data_pkts, 1, 10, 4)
	local split_n = wiz_clamp(desync.arg.split, 1, 32, 2)
	local cnt = (st and st.wiz_dp_cnt or 0)

	local data = desync.dis.payload or ""
	if #data == 0 or desync.l7payload == "empty" then
		return verdict
	end

	cnt = cnt + 1
	if st then st.wiz_dp_cnt = cnt end
	if cnt > max_pkts then
		if b_debug then DLOG("data_phase_shield: cutoff after " .. max_pkts .. " data packets") end
		instance_cutoff_shim(ctx, desync)
		return verdict
	end

	if #data >= split_n + 2 then
		local opts_orig = wiz_opts_orig(desync)
		local opts_fake = wiz_opts_fake(desync)
		if tostring(desync.arg.decoy or "1") == "1" and wiz_has_fooling(desync.arg) then
			rawsend_payload_segmented(desync, string.rep("\x17", split_n), 0, opts_fake)
		end
		if rawsend_payload_segmented(desync, string.sub(data, 1, split_n), 0, opts_orig)
			and rawsend_payload_segmented(desync, string.sub(data, split_n + 1), split_n, opts_orig) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
	return verdict
end

-- 4. TLS Record-Layer Framing Desync (Stage 2 - zero stream length drift)
-- Injects fooled TLS framing decoys (AppData / CCS / bogus Handshake record) at byte 0
-- while splitting untouched real ClientHello bytes at record-header + SNI boundaries.
-- args: style=<appdata|ccs|splitrec> (def "appdata"), order=<rev|fwd> (def "rev"), pos (def "5,midsld"), repeats=<1..4>, host, nodrop
function tls_rec_poison(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		if replay_first(desync) then
			if #data >= 10 and string.byte(data, 1) == 0x16 then
				local opts_orig = wiz_opts_orig(desync)
				local opts_fake = wiz_opts_fake(desync)
				local style = tostring(desync.arg.style or "appdata")
				local order = tostring(desync.arg.order or "rev")
				local rep = wiz_clamp(desync.arg.repeats, 1, 4, 1)
				local decoy_len = math.min(#data, (style == "splitrec") and 96 or 64)
				local decoy
				if style == "ccs" then
					local hdr = "\x14\x03\x03\x00\x01\x01\x17\x03\x03\x40\x00"
					decoy = hdr .. string.rep("\xa5", math.max(0, decoy_len - #hdr))
				elseif style == "splitrec" then
					local host = wiz_pick_host(desync, (desync.dis.tcp.th_sport or 3) + #data)
					local hdr = "\x16\x03\x01\x00\x04\x01\x00\x00\x00\x16\x03\x01\x00\x20"
					local body_len = math.max(8, decoy_len - #hdr)
					decoy = hdr .. genhost(body_len, host)
				else
					local hdr = "\x17\x03\x03\x40\x00"
					decoy = hdr .. string.rep("\x5a", math.max(0, decoy_len - #hdr))
				end
				decoy = string.sub(decoy, 1, decoy_len)

				local spos = desync.arg.pos or "5,midsld"
				local pos = resolve_multi_pos(data, desync.l7payload, spos)
				delete_pos_1(pos)
				-- Ensure a split right after the 5-byte TLS record header (at 1-based byte 6).
				local has_rec_split = false
				for _, p in ipairs(pos) do
					if p == 6 then has_rec_split = true break end
				end
				if not has_rec_split and #data > 6 then
					table.insert(pos, 6)
					table.sort(pos)
				end
				if #pos == 0 then
					pos = { math.min(6, #data) }
				end

				if b_debug then
					DLOG("tls_rec_poison: style=" .. style .. " order=" .. order .. " splits=" .. table.concat(pos, ","))
				end

				for _ = 1, rep do
					if not rawsend_payload_segmented(desync, decoy, 0, opts_fake) then
						return VERDICT_PASS
					end
				end

				if order == "fwd" then
					for i = 0, #pos do
						local p1 = pos[i] or 1
						local p2 = (i < #pos) and (pos[i + 1] - 1) or #data
						if p1 <= p2 then
							if not rawsend_payload_segmented(desync, string.sub(data, p1, p2), p1 - 1, opts_orig) then
								return VERDICT_PASS
							end
						end
					end
				else
					for i = #pos, 0, -1 do
						local p1 = pos[i] or 1
						local p2 = (i < #pos) and (pos[i + 1] - 1) or #data
						if p1 <= p2 then
							if not rawsend_payload_segmented(desync, string.sub(data, p1, p2), p1 - 1, opts_orig) then
								return VERDICT_PASS
							end
						end
					end
				end

				replay_drop_set(desync)
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end

-- 5. Per-Flow Polymorphic Rotor (Stage 1 + Stage 2)
-- Mutates technique, white SNI, split offset, and timing per connection and rotates
-- immediately on TCP retransmission to defeat adaptive ISP/TSPU classifiers.
-- args: mode=<mix|stealth|aggressive> (def "mix"), delay_max=<0..50> (def 24), nodrop
function poly_rotor(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		local key = host_or_ip(desync) or "default"
		local pst = wiz_lru_get(key)
		if type(is_retransmission) == "function" and is_retransmission(desync) then
			pst.branch = (pst.branch + 1) % 4
		end
		if replay_first(desync) then
			pst.hits = pst.hits + 1
			local flow_st = wiz_track_state(desync)
			if not (flow_st and flow_st.wiz_poly_br ~= nil) then
				local seed = ((desync.dis.tcp.th_sport or 17) + pst.hits + math.random(1, 997))
				local br = (pst.branch + (seed % 2)) % 4
				if flow_st then
					flow_st.wiz_poly_br = br
					flow_st.wiz_poly_seed = seed
				end
				pst.last_br = br
			end
			local br = flow_st and flow_st.wiz_poly_br or pst.last_br or 0
			local seed = flow_st and flow_st.wiz_poly_seed or pst.hits
			local mode = tostring(desync.arg.mode or "mix")
			local rep = (mode == "aggressive") and 2 or 1
			local delay_max = wiz_clamp(desync.arg.delay_max, 0, 50, 24)
			local host = wiz_pick_host(desync, seed)
			local jit = (seed % 5) - 2
			local pos_expr = (jit == 0) and "midsld" or ((jit > 0) and ("midsld+" .. jit) or ("midsld" .. jit))

			local sub_arg = {}
			for k, v in pairs(desync.arg) do
				sub_arg[k] = v
			end
			sub_arg.host = host
			sub_arg.repeats = rep

			if br == 0 then
				sub_arg.style = ((seed % 2) == 0) and "appdata" or "ccs"
				sub_arg.order = "rev"
				sub_arg.pos = "5," .. pos_expr
				return tls_rec_poison(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			elseif br == 1 then
				sub_arg.split = pos_expr
				sub_arg.overlap = 12 + (seed % 17)
				return sni_shadow_overlap(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			elseif br == 2 then
				if delay_max >= 8 then
					sub_arg.delay = 8 + (seed % (delay_max - 7))
					sub_arg.pos = pos_expr
					sub_arg.decoy = (mode == "stealth") and "0" or "1"
					return temporal_choke(ctx, wiz_shallow_copy_desync(desync, sub_arg))
				end
				sub_arg.pos = "1," .. pos_expr
				return multidisorder(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			else
				sub_arg.pos = "1," .. pos_expr
				sub_arg.seqovl = tostring(1 + (seed % 2))
				return multidisorder(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end

-- 6. Topology-Aware Hop-Adaptive Phantom Twin + SABR Micro-Split (v2)
-- Selects zero-fake surgical reverse micro-disorder on near-hop ISP edge caches (e.g. local
-- metro GGC <=near_hops away or IPs that answered with TCP RST to fake injection), and full
-- exact-clone JA4/PQMLKEM Phantom Twin + PAWS shadow + SNI-hole ghost on core/backbone TSPU.
-- Both modes finish with lightweight 2B forward micro-splits on the first sabr_split AppData pkts.
-- args: split=<posmarker> (def "midsld"), dual=<0|1> (def 1), near_hops=<0..12> (def 6),
--       sabr_split=<0..4> (def 2), host, repeats=<1..3> (def 1), nodrop
function phantom_twin(ctx, desync)
	if not desync.dis or not desync.dis.tcp then
		if not (desync.dis and desync.dis.icmp) and type(instance_cutoff_shim) == "function" then
			instance_cutoff_shim(ctx, desync)
		end
		return
	end

	local st = wiz_track_state(desync)
	local ip = (type(host_ip) == "function") and host_ip(desync) or nil

	if not desync.outgoing then
		if st and st.wiz_pt_mode == "twin" and type(bitand) == "function"
			and bitand(desync.dis.tcp.th_flags or 0, TH_RST or 4) ~= 0 then
			wiz_pt_clean_mark(ip, 300)
			if b_debug then
				DLOG("phantom_twin: incoming RST on twin flow -> marked " .. tostring(ip) .. " clean for 300s")
			end
		end
		local in_seq = (type(pos_get) == "function") and (pos_get(desync, "s") or 0) or 0
		if in_seq > 1600 or #(desync.dis.payload or "") > 1600 then
			if type(instance_cutoff_shim) == "function" then
				instance_cutoff_shim(ctx, desync, false)
			end
		end
		if desync.arg.dir ~= "in" then
			return VERDICT_PASS
		end
	end

	if not direction_check(desync) then return end

	local sabr_max = wiz_clamp(desync.arg.sabr_split, 0, 4, 2)

	if desync.l7payload == "tls_client_hello" then
		local data = desync.reasm_data or desync.dis.payload or ""
		local is_twin_retrans = (st and st.wiz_pt_mode == "twin"
			and type(is_retransmission) == "function" and is_retransmission(desync))
		local force_heal = (desync.arg and tostring(desync.arg.force_heal or "") == "1")
		if #data >= 16 and (replay_first(desync) or is_twin_retrans or force_heal) then
			local hr = resolve_range(data, desync.l7payload, "host,endhost-1", true)
			if not hr or hr[1] <= 1 or hr[2] < hr[1] or hr[2] > #data then
				if type(multidisorder) == "function" then
					return multidisorder(ctx, wiz_shallow_copy_desync(desync, { pos = "1,midsld", nodrop = desync.arg.nodrop }))
				end
				return VERDICT_PASS
			end

			local h1, h2 = hr[1], hr[2]
			local mid = resolve_pos(data, desync.l7payload, desync.arg.split or "midsld")
			if not mid or mid <= h1 or mid > h2 then
				if h2 > h1 then
					mid = math.floor((h1 + h2 + 1) / 2)
					if mid <= h1 then mid = h1 + 1 end
					if mid > h2 then mid = h2 end
				else
					mid = h1
				end
			end

			local opts_orig = wiz_opts_orig(desync)
			local hops = wiz_estimate_hops(desync)
			local near_lim = wiz_clamp(desync.arg.near_hops, 0, 12, 6)
			local clean_rec = ip and wiz_pt_clean_get(ip) or nil
			local use_clean = (near_lim > 0 and hops ~= nil and hops <= near_lim)
				or (clean_rec ~= nil and clean_rec.clean_until > os.time())
			if is_twin_retrans then
				if ip then wiz_pt_clean_mark(ip, 300) end
				use_clean = true
				if b_debug then
					DLOG("phantom_twin: retransmit on twin flow -> auto-healed to Mode A clean for " .. tostring(ip))
				end
			end

			if use_clean then
				local seen_cut, cuts = {}, {}
				local function add_cut(p)
					p = math.floor(tonumber(p) or 0)
					if p >= 2 and p <= #data and not seen_cut[p] then
						seen_cut[p] = true
						cuts[#cuts + 1] = p
					end
				end
				add_cut(2)
				add_cut(h1 + 1)
				if mid - 2 > h1 + 1 then add_cut(mid - 2) end
				if mid > h1 + 1 and mid <= h2 then add_cut(mid) end
				if mid + 2 <= h2 then add_cut(mid + 2) end
				if h2 > mid then add_cut(h2) end
				if h2 + 1 <= #data then add_cut(h2 + 1) end
				table.sort(cuts)

				if b_debug then
					DLOG("phantom_twin[clean]: hops=" .. tostring(hops) .. " cuts=" .. table.concat(cuts, ",") .. " len=" .. #data)
				end

				if #cuts == 0 then
					return VERDICT_PASS
				end
				if not rawsend_payload_segmented(desync, string.sub(data, cuts[#cuts]), cuts[#cuts] - 1, opts_orig) then
					return VERDICT_PASS
				end
				for i = #cuts - 1, 1, -1 do
					local p1, p2 = cuts[i], cuts[i + 1] - 1
					if p1 <= p2 then
						if not rawsend_payload_segmented(desync, string.sub(data, p1, p2), p1 - 1, opts_orig) then
							return VERDICT_PASS
						end
					end
				end
				if not rawsend_payload_segmented(desync, string.sub(data, 1, cuts[1] - 1), 0, opts_orig) then
					return VERDICT_PASS
				end

				if st then
					st.wiz_pt_ch = true
					st.wiz_pt_dp = 0
					st.wiz_pt_mode = "clean"
				end
				replay_drop_set(desync)
				if sabr_max == 0 and (not desync.replay_piece_count or desync.replay_piece == desync.replay_piece_count) and type(instance_cutoff_shim) == "function" then
					instance_cutoff_shim(ctx, desync)
				end
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end

			local fake_host = wiz_exact_sni(h2 - h1 + 1, (desync.dis.tcp.th_sport or 13) + h1 + #data, desync.arg.host)
			local twin = string.sub(data, 1, h1 - 1) .. fake_host .. string.sub(data, h2 + 1)
			local opts_fake
			if wiz_has_fooling(desync.arg) then
				opts_fake = wiz_opts_fake(desync)
				if opts_fake.fooling and desync.arg.badsum ~= nil and desync.arg.tcp_ack == nil and desync.arg.tcp_seq == nil then
					local nf = {}
					for k, v in pairs(opts_fake.fooling) do nf[k] = v end
					nf.tcp_ack = -66000
					opts_fake.fooling = nf
				end
			else
				opts_fake = {
					rawsend = rawsend_opts(desync),
					reconstruct = { badsum = true },
					ipfrag = {},
					ipid = desync.arg,
					fooling = { badsum = true, tcp_ack = -66000 },
				}
			end

			if b_debug then
				DLOG("phantom_twin[twin]: hops=" .. tostring(hops) .. " len=" .. #data .. " sni=" .. (h1 - 1) .. "-" .. (h2 - 1) .. " mid=" .. (mid - 1) .. " decoy=" .. fake_host)
			end

			local rep = wiz_clamp(desync.arg.repeats, 1, 3, 1)
			for _ = 1, rep do
				if not rawsend_payload_segmented(desync, twin, 0, opts_fake) then
					return VERDICT_PASS
				end
			end

			local tsidx = (type(find_tcp_option) == "function" and TCP_KIND_TS and desync.dis.tcp.options)
				and find_tcp_option(desync.dis.tcp.options, TCP_KIND_TS) or nil
			local tsopt = tsidx and desync.dis.tcp.options[tsidx] or nil
			if tostring(desync.arg.dual or "1") == "1" and desync.arg.tcp_ts == nil and tsopt and tsopt.data and #tsopt.data == 8 then
				local opts_paws = {
					rawsend = rawsend_opts_base(desync),
					reconstruct = {},
					ipfrag = {},
					ipid = desync.arg,
					fooling = { tcp_ts = -600000, tcp_ack = -66000 },
				}
				local s_off, shadow
				if h1 <= 1200 then
					s_off = 0
					shadow = string.sub(data, 1, h1 - 1) .. fake_host .. string.sub(data, h2 + 1, math.min(#data, h2 + 16))
				else
					local s_start = math.max(1, h1 - 32)
					s_off = s_start - 1
					shadow = string.sub(data, s_start, h1 - 1) .. fake_host .. string.sub(data, h2 + 1, math.min(#data, h2 + 16))
				end
				rawsend_payload_segmented(desync, shadow, s_off, opts_paws)
			end

			local has_rec = (h1 > 6 and string.byte(data, 1) == 0x16)
			local pre_s = has_rec and 6 or 1
			if h2 < #data then
				if not rawsend_payload_segmented(desync, string.sub(data, h2 + 1), h2, opts_orig) then
					return VERDICT_PASS
				end
			end
			if mid > h1 and mid <= h2 then
				if not rawsend_payload_segmented(desync, string.sub(data, mid, h2), mid - 1, opts_orig) then
					return VERDICT_PASS
				end
			end
			rawsend_payload_segmented(desync, fake_host, h1 - 1, opts_fake)
			if h1 + 1 <= mid - 1 then
				if not rawsend_payload_segmented(desync, string.sub(data, h1 + 1, mid - 1), h1, opts_orig) then
					return VERDICT_PASS
				end
			end
			if not rawsend_payload_segmented(desync, string.sub(data, pre_s, h1), pre_s - 1, opts_orig) then
				return VERDICT_PASS
			end
			if has_rec then
				if not rawsend_payload_segmented(desync, string.sub(data, 2, 5), 1, opts_orig) then
					return VERDICT_PASS
				end
				if not rawsend_payload_segmented(desync, string.sub(data, 1, 1), 0, opts_orig) then
					return VERDICT_PASS
				end
			end

			if st then
				st.wiz_pt_ch = true
				st.wiz_pt_dp = 0
				st.wiz_pt_mode = "twin"
			end
			replay_drop_set(desync)
			if sabr_max == 0 and (not desync.replay_piece_count or desync.replay_piece == desync.replay_piece_count) and type(instance_cutoff_shim) == "function" then
				instance_cutoff_shim(ctx, desync)
			end
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
		if replay_drop(desync) then
			if sabr_max == 0 and (not desync.replay_piece_count or desync.replay_piece == desync.replay_piece_count) and type(instance_cutoff_shim) == "function" then
				instance_cutoff_shim(ctx, desync)
			end
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
		return VERDICT_PASS
	end

	if st and st.wiz_pt_ch and desync.l7payload ~= "tls_client_hello" and desync.l7payload ~= "empty" then
		if sabr_max == 0 then
			if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
			return VERDICT_PASS
		end
		local p = desync.dis.payload or ""
		if #p == 0 then return VERDICT_PASS end
		local dp = (st.wiz_pt_dp or 0) + 1
		st.wiz_pt_dp = dp
		if dp > sabr_max then
			if b_debug then DLOG("phantom_twin: sabr_split cutoff after " .. sabr_max .. " data packets") end
			if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
			return VERDICT_PASS
		end
		if #p >= 6 and string.byte(p, 1) == 0x17 then
			local opts_orig = wiz_opts_orig(desync)
			if rawsend_payload_segmented(desync, string.sub(p, 1, 2), 0, opts_orig)
				and rawsend_payload_segmented(desync, string.sub(p, 3), 2, opts_orig) then
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end
		end
	end
end

-- 7. Real-Time GGC Post-SYN TLS-Blackhole & SABR Pulse Guard
-- Breaks 2-5 minute TSPU blackholes on foreign/backup GGC nodes (*.googlevideo.com, *.c.youtube.com):
--   - Retransmit #1 / SABR stall (<sabr_ok bytes): orthogonal in-connection self-heal (phantom_twin / 2B AppData split)
--   - Retransmit #2 (or quarantined IP): local RST in pre-NAT mode; non-drop tls_rec_poison escalation in postnat mode
--   - Auto-disables (instance_cutoff_shim) once >alive_ok bytes arrive from server (0% CPU during streaming)
-- args: retrans=<1..5> (def 2), ban_ttl=<30..3600> (def 600), ban_fails=<1..5> (def 2),
--       heal=<0|1> (def 1), maxseq=<4096..262144> (def 65536), in_ok=<1024..65536> (def 4096),
--       sabr_ok=<4096..131072> (def 32768), scope=<ggc|all> (def "ggc")
function ggc_stall_guard(ctx, desync)
	if not desync.dis or not desync.dis.tcp then
		if not (desync.dis and desync.dis.icmp) and type(instance_cutoff_shim) == "function" then
			instance_cutoff_shim(ctx, desync)
		end
		return VERDICT_PASS
	end

	local scope = tostring((desync.arg and desync.arg.scope) or "ggc")
	local host = desync.track and desync.track.hostname
	local ip = (type(host_ip) == "function") and host_ip(desync) or nil
	local ip_rec = wiz_ggc_ip_get(ip)
	local st = wiz_track_state(desync)
	local in_ok = wiz_clamp(desync.arg and desync.arg.in_ok, 1024, 65536, 4096)
	local sabr_ok = wiz_clamp(desync.arg and desync.arg.sabr_ok, 4096, 131072, 32768)
	local alive_ok = (host and wiz_is_ggc_host(host)) and sabr_ok or in_ok
	local has_ifin = (desync.ifin and desync.ifin ~= "" and desync.ifin ~= 0)

	if not desync.outgoing then
		local in_seq = (type(pos_get) == "function") and (pos_get(desync, "s") or 0) or 0
		if in_seq > alive_ok then
			if st then st.wiz_ggc_alive = true end
			if ip_rec then
				ip_rec.fails = 0
				ip_rec.banned_until = 0
			end
			if type(instance_cutoff_shim) == "function" then
				instance_cutoff_shim(ctx, desync)
			end
		end
		return VERDICT_PASS
	end

	if st and st.wiz_ggc_alive then
		if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
		return VERDICT_PASS
	end
	if scope ~= "all" and host and not wiz_is_ggc_host(host) then
		if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
		return VERDICT_PASS
	end

	local now = os.time()
	local data = desync.reasm_data or desync.dis.payload or ""
	if ip_rec and ip_rec.banned_until > now and #data > 0 and (scope == "all" or not host or wiz_is_ggc_host(host)) then
		if has_ifin then
			wiz_send_client_rst(desync)
			if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
			return VERDICT_DROP
		else
			if desync.l7payload == "tls_client_hello" then
				if st and st.wiz_pt_mode then
					if type(multidisorder) == "function" then
						return multidisorder(ctx, wiz_shallow_copy_desync(desync, { pos = "1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1" }))
					end
					return tls_rec_poison(ctx, wiz_shallow_copy_desync(desync, { style = "ccs", order = "rev", tcp_ts = -600000 }))
				elseif not (st and st.wiz_ggc_esc) then
					if st then st.wiz_ggc_esc = 1 end
					return phantom_twin(ctx, wiz_shallow_copy_desync(desync, { badsum = true, dual = 1, near_hops = 6, split = "midsld", sabr_split = 2, force_heal = "1" }))
				else
					local hops = wiz_estimate_hops(desync)
					if hops ~= nil and hops <= 6 and type(multidisorder) == "function" then
						return multidisorder(ctx, wiz_shallow_copy_desync(desync, { pos = "1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1" }))
					end
					return tls_rec_poison(ctx, wiz_shallow_copy_desync(desync, { style = "ccs", order = "rev", tcp_ts = -600000 }))
				end
			end
			if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
			return VERDICT_PASS
		end
	end

	if st and st.wiz_ggc_rst_sent then
		return VERDICT_DROP
	end

	local maxseq = wiz_clamp(desync.arg and desync.arg.maxseq, 4096, 262144, 65536)
	local out_seq = (type(pos_get) == "function") and (pos_get(desync, "s") or 0) or 0
	if #data > 0 and st and not st.wiz_ggc_t0 then
		st.wiz_ggc_t0 = now
	end
	local rev_seq_now = (type(pos_get) == "function") and (pos_get(desync, "s", true) or 0) or 0
	local is_retrans = (#data > 0 and out_seq <= maxseq and type(is_retransmission) == "function" and is_retransmission(desync))
	-- Detect silent post-ACK ServerHello blackholes (ClientHello ACKed, ServerHello dropped -> 0 retrans)
	local is_silent_stall = (#data > 0 and out_seq <= maxseq and rev_seq_now <= 1600 and st and st.wiz_ggc_t0 and (now - st.wiz_ggc_t0) >= 2 and (not st.wiz_ggc_silent_ts or (now - st.wiz_ggc_silent_ts) >= 2))
	if is_retrans or is_silent_stall then
		if is_silent_stall and st then st.wiz_ggc_silent_ts = now end
		local rev_seq = rev_seq_now
		if rev_seq <= alive_ok then
			local is_first_piece = (type(replay_first) ~= "function") or replay_first(desync)
			local cnt = (st and st.wiz_ggc_retrans) or 0
			if is_first_piece then
				cnt = cnt + 1
				if st then st.wiz_ggc_retrans = cnt end
			end
			local heal = wiz_clamp(desync.arg and desync.arg.heal, 0, 1, 1)
			local retrans_lim = wiz_clamp(desync.arg and desync.arg.retrans, 1, 5, 2)
			if cnt == 1 and heal == 1 then
				if desync.l7payload == "tls_client_hello" then
					if st and st.wiz_pt_mode then
						if b_debug then DLOG("ggc_stall_guard: retrans #1 after phantom_twin -> orthogonal multidisorder") end
						if type(multidisorder) == "function" then
							return multidisorder(ctx, wiz_shallow_copy_desync(desync, { pos = "1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1" }))
						end
						return tls_rec_poison(ctx, wiz_shallow_copy_desync(desync, { style = "ccs", order = "rev", tcp_ts = -600000 }))
					end
					if b_debug then DLOG("ggc_stall_guard: retrans #1 -> orthogonal phantom_twin heal") end
					return phantom_twin(ctx, wiz_shallow_copy_desync(desync, { badsum = true, dual = 1, near_hops = 6, split = "midsld", sabr_split = 2, force_heal = "1" }))
				elseif #data >= 6 and string.byte(data, 1) == 0x17 then
					local opts_orig = wiz_opts_orig(desync)
					if b_debug then DLOG("ggc_stall_guard: SABR stall (rev=" .. rev_seq .. ") -> 2B AppData split") end
					if rawsend_payload_segmented(desync, string.sub(data, 1, 2), 0, opts_orig)
						and rawsend_payload_segmented(desync, string.sub(data, 3), 2, opts_orig) then
						replay_drop_set(desync)
						return VERDICT_DROP
					end
				end
			end
			if cnt >= retrans_lim then
				if ip_rec and not (st and st.wiz_ggc_counted) then
					if st then st.wiz_ggc_counted = true end
					if (now - ip_rec.last_fail) > 120 then
						ip_rec.fails = 0
					end
					ip_rec.fails = ip_rec.fails + 1
					ip_rec.last_fail = now
					local ban_fails = wiz_clamp(desync.arg and desync.arg.ban_fails, 1, 5, 2)
					local ban_ttl = wiz_clamp(desync.arg and desync.arg.ban_ttl, 30, 3600, 600)
					if ip_rec.fails >= ban_fails then
						ip_rec.banned_until = now + ban_ttl
						if b_debug then
							DLOG("ggc_stall_guard: quarantined IP " .. tostring(ip) .. " for " .. ban_ttl .. "s")
						end
					end
				end
				if has_ifin then
					if st then st.wiz_ggc_rst_sent = true end
					wiz_send_client_rst(desync)
					if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
					return VERDICT_DROP
				else
					if desync.l7payload == "tls_client_hello" then
						local hops = wiz_estimate_hops(desync)
						if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
						if hops ~= nil and hops <= 6 and type(multidisorder) == "function" then
							if b_debug then DLOG("ggc_stall_guard: postnat local-hop escalation -> pure multidisorder") end
							return multidisorder(ctx, wiz_shallow_copy_desync(desync, { pos = "1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1" }))
						end
						if b_debug then DLOG("ggc_stall_guard: postnat escalation -> tls_rec_poison") end
						return tls_rec_poison(ctx, wiz_shallow_copy_desync(desync, { style = "ccs", order = "rev", tcp_ts = -600000 }))
					end
					if type(instance_cutoff_shim) == "function" then instance_cutoff_shim(ctx, desync) end
					return VERDICT_PASS
				end
			end
		end
	end

	return VERDICT_PASS
end
