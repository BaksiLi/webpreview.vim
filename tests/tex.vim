" TeX host bridge through a real job/channel loopback reader: queued options,
" host build control, session reuse and stop all cross the wire.
set nocompatible
let s:package = fnamemodify(resolve(expand('<sfile>:p')), ':h:h')
execute 'set runtimepath^='.fnameescape(s:package)
runtime plugin/webpreview.vim

let s:source = tempname().'.tex'
let s:pdf = tempname().'.pdf'
let s:log = tempname()
call writefile(['x'], s:pdf)
call writefile([], s:log)
let $FAKE_READER_LOG = s:log
let g:webpreview_tex_command = ['python3', s:package.'/tests/fixtures/fake_reader.py']

function! TestShow(url) abort
  let g:shown = a:url
  return 1
endfunction
let g:webpreview_browserfunc = 'TestShow'

" Wait until the fake reader logged at least min lines; return them all.
function! s:Sent(min, ...) abort
  let l:lines = []
  for l:i in range(get(a:000, 0, 150))
    let l:lines = filereadable(s:log) ? readfile(s:log) : []
    if len(l:lines) >= a:min | return l:lines | endif
    sleep 20m
  endfor
  return l:lines
endfunction

let s:controlled = -1
function! s:Control(enabled) abort
  let s:controlled = a:enabled ? 1 : 0
  return !a:enabled
endfunction

call assert_true(webpreview#tex#open(s:pdf, s:source,
      \ {'build': {'continuous': v:true, 'control': function('s:Control')}}))
let s:sent = s:Sent(1)
call assert_match('"event":"build"', s:sent[0])
call assert_match('"continuous":true', s:sent[0],
      \ 'queued host build state is delivered once the reader is ready')

" The reader answered our state with a checkbox request; the host control's
" actual state goes back on the same pipe.
for s:i in range(150)
  if s:controlled >= 0 | break | endif
  sleep 20m
endfor
call assert_equal(0, s:controlled, 'reader build requests reach the host control')
call assert_equal(2, len(s:Sent(2)),
      \ 'the actual host state answers the request')
call assert_match('"continuous":true', s:Sent(0)[-1])

call webpreview#tex#build_state(v:false)
call assert_equal(3, len(s:Sent(3)),
      \ 'host-initiated changes also reach the reader')
call assert_match('"continuous":false', s:Sent(0)[-1])

" Reuse without a build option asks the reader to open and keeps the control.
call webpreview#tex#open(s:pdf, s:source, {'reuse': 1})
let s:sent = s:Sent(4)
call assert_match('"event":"open"', s:sent[-1])

" A bare v:false withdraws host control: a bare event hides the browser option.
call webpreview#tex#open(s:pdf, s:source, {'build': v:false})
call assert_equal(5, len(s:Sent(5)))
call assert_equal('{"event":"build"}', s:Sent(0)[-1])
sleep 100m
call assert_equal(0, s:controlled, 'no further control call after withdrawal')

call webpreview#tex#stop()
" A reopened session is a fresh reader: it receives the queued state again.
call assert_true(webpreview#tex#open(s:pdf, s:source, {'build': v:false}))
call assert_equal(6, len(s:Sent(6)), 'a new reader receives the queued state')
call assert_equal('{"event":"build"}', s:Sent(0)[-1])
call webpreview#tex#stop()

if !empty(v:errors)
  for s:error in v:errors | echomsg s:error | endfor
  cquit
endif
qall!
