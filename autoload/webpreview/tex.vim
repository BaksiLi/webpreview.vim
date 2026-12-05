" One Vim owns one browser reader. The host keeps save/build policy.

let s:browser = get(s:, 'browser', {})
let s:command = ['python3', fnamemodify(resolve(expand('<sfile>:p')), ':h:h:h').'/bin/webpreview']

function! webpreview#tex#current(...) abort
  if &l:filetype !=# 'tex'
    call webpreview#notify('TEX PREVIEW', ['Open a TeX source to preview it.'], 1)
    return 0
  endif
  let l:state = get(b:, 'vimtex', {})
  let l:main = get(l:state, 'tex', expand('%:p'))
  let l:root = get(l:state, 'root', fnamemodify(l:main, ':h'))
  let l:compiler = get(l:state, 'compiler', {})
  let l:pdf = has_key(l:compiler, 'get_file') ? l:compiler.get_file('pdf') : fnamemodify(l:main, ':r').'.pdf'
  let l:files = has_key(l:state, 'get_sources') ? l:state.get_sources() : [l:main]
  let l:fls = has_key(l:compiler, 'get_file') ? l:compiler.get_file('fls') : fnamemodify(l:pdf, ':r').'.fls'
  if filereadable(l:fls)
    for l:line in readfile(l:fls)
      if l:line =~# '^INPUT ' | call add(l:files, strpart(l:line, 6)) | endif
    endfor
  endif
  let l:inputs = [l:main]
  let l:root = fnamemodify(resolve(l:root), ':p')
  for l:file in l:files
    let l:path = l:file =~# '^\%(/\|\a:[/\\]\)' ? l:file : l:root.'/'.l:file
    let l:path = resolve(fnamemodify(l:path, ':p'))
    if stridx(l:path, l:root) == 0 && filereadable(l:path) && l:path !=# l:pdf
          \ && l:path =~# '\.\%(tex\|ltx\|bib\|sty\|cls\|bst\|png\|jpe\?g\|pdf\|eps\)$'
      call add(l:inputs, l:path)
    endif
  endfor
  let l:diff = {'event': 'diff', 'files': uniq(sort(l:inputs)),
        \ 'engine': has_key(l:compiler, 'get_engine') ? l:compiler.get_engine() : '-pdf'}
  if a:0
    let l:diff.base = filereadable(expand(a:1)) ? fnamemodify(expand(a:1), ':p') : a:1
  endif
  return webpreview#tex#open(l:pdf, l:main, {'reuse': 1, 'diff': l:diff})
endfunction

function! s:BrowserReady(reader, channel, line) abort
  if a:reader isnot s:browser | return | endif
  let l:event = json_decode(a:line)
  if l:event.event ==# 'ready'
    let a:reader.url = l:event.url
    call webpreview#present(a:reader.url, 'PDF')
    call s:Flush()
  elseif l:event.event ==# 'source'
    call webpreview#defer(l:event)
  elseif l:event.event ==# 'build'
    if has_key(a:reader, 'build_control')
      call webpreview#tex#build_state(call(a:reader.build_control, [l:event.continuous]))
    endif
  elseif l:event.event ==# 'open'
    call webpreview#present(a:reader.url, 'PDF')
  elseif l:event.event ==# 'error'
    call webpreview#notify('PDF POSITION', [l:event.message], 1)
  endif
endfunction

" Apply the optional host build control to a reader dict.  'control' is a
" Funcref that turns the requested state into the actual one; it is not
" serializable, so only the resulting state crosses the channel.
function! s:SetBuild(reader, options) abort
  if !has_key(a:options, 'build') | return | endif
  let l:build = a:options.build
  if type(l:build) is v:t_dict && has_key(l:build, 'control')
    let a:reader.build_control = l:build.control
  else
    " Older Vim reports E716 from unlet! when a Dictionary key is absent.
    if has_key(a:reader, 'build_control') | call remove(a:reader, 'build_control') | endif
  endif
  " A bare event withdraws the control entirely; the reader hides the option.
  let a:reader.build = type(l:build) is v:t_dict
        \ ? {'event': 'build', 'continuous': get(l:build, 'continuous') ? v:true : v:false}
        \ : {'event': 'build'}
endfunction

" Hosts report the actual live-build state whenever it changes, so a checkbox
" in the browser shows what the editor really does.
function! webpreview#tex#build_state(enabled) abort
  if s:Phase() ==# '' | return | endif
  let s:browser.build = {'event': 'build', 'continuous': a:enabled ? v:true : v:false}
  call s:Flush()
endfunction

" Reader phases: starting (job, no URL yet) → ready → switching, while a
" replacement waits for the old process to exit. Callbacks compare reader
" identity, so a replaced reader never acts on its successor.
function! s:Phase() abort
  if !has_key(s:browser, 'job') || job_status(s:browser.job) !=# 'run' | return '' | endif
  return has_key(s:browser, 'next') ? 'switching' : has_key(s:browser, 'url') ? 'ready' : 'starting'
endfunction

function! s:Send(message) abort
  call ch_sendraw(job_getchannel(s:browser.job), json_encode(a:message)."\n")
endfunction

" Options queued before the reader was ready cross the pipe once it has a URL.
function! s:Flush() abort
  if s:Phase() !=# 'ready' | return | endif
  for l:key in ['diff', 'forward', 'build']
    if has_key(s:browser, l:key) | call s:Send(remove(s:browser, l:key)) | endif
  endfor
endfunction

function! s:BrowserError(reader, channel, line) abort
  if a:reader isnot s:browser | return | endif
  " stderr is a diagnostic stream, not one notification per traceback line.
  echomsg 'PDF reader: '.a:line
endfunction

function! s:BrowserExited(reader, job, status) abort
  if a:reader is s:browser && has_key(a:reader, 'next')
    call webpreview#tex#open(a:reader.next.pdf,
          \ a:reader.next.main, a:reader.next.options)
    return
  endif
  if a:reader is s:browser
    let s:browser = {}
    if a:status != 0
      call webpreview#notify('PDF READER STOPPED', [
            \ 'Reader exited with status '.a:status.'. Details: :messages',
            \ 'Use :WebPreview to start it again.'], 1)
    endif
  endif
endfunction

function! webpreview#tex#open(pdf, main, ...) abort
  let l:options = get(a:000, 0, {})
  if s:Phase() ==# 'ready' && s:browser.pdf ==# a:pdf && s:browser.main ==# a:main
    call s:SetBuild(s:browser, l:options)
    for l:key in ['diff', 'forward']
      if has_key(l:options, l:key)
        let s:browser[l:key] = l:options[l:key]
      endif
    endfor
    call s:Flush()
    if get(l:options, 'show', 1)
      if get(l:options, 'reuse', 0)
        call s:Send({'event': 'open'})
      else
        call webpreview#present(s:browser.url, 'PDF')
      endif
    endif
    return 1
  endif
  if !filereadable(a:pdf)
    call webpreview#notify('PDF NOT BUILT YET', ['Build the paper first: '.a:pdf], 1)
    return 0
  endif
  if s:Phase() !=# ''
    let s:browser.next = {'pdf': a:pdf, 'main': a:main, 'options': l:options}
    call job_stop(s:browser.job)
    return 1
  endif
  let l:command = copy(get(g:, 'webpreview_tex_command', s:command))
  if !executable(l:command[0])
    call webpreview#notify('PDF BROWSER UNAVAILABLE', ['Executable not found: '.l:command[0]], 1)
    return 0
  endif
  let s:browser = {'pdf': a:pdf, 'main': a:main}
  call s:SetBuild(s:browser, l:options)
  for l:key in ['diff', 'forward']
    if has_key(l:options, l:key)
      let s:browser[l:key] = l:options[l:key]
    endif
  endfor
  let l:command += [
        \ '--pdf', a:pdf, '--editor', a:main, '--serve',
        \ '--url-host', get(g:, 'webpreview_host', '127.0.0.1'),
        \ '--port', string(get(g:, 'webpreview_tex_port', 0))]
  let s:browser.job = job_start(l:command, {
        \ 'in_io': 'pipe',
        \ 'out_cb': function('s:BrowserReady', [s:browser]),
        \ 'err_cb': function('s:BrowserError', [s:browser]),
        \ 'exit_cb': function('s:BrowserExited', [s:browser]),
        \ })
  return job_status(s:browser.job) !=# 'fail'
endfunction

" Following never starts or retargets a reader: it moves the one already open for this PDF.
function! webpreview#tex#follow(pdf, main, position) abort
  if s:Phase() !=# 'ready' || s:browser.pdf !=# a:pdf || s:browser.main !=# a:main
    return 0
  endif
  call s:Send(extend(copy(a:position), {'follow': v:true}))
  return 1
endfunction

function! webpreview#tex#stop() abort
  let l:reader = s:browser
  let s:browser = {}
  if has_key(l:reader, 'job') | call job_stop(l:reader.job) | endif
endfunction

augroup webpreview_tex
  autocmd!
  autocmd VimLeavePre * call webpreview#tex#stop()
augroup END
