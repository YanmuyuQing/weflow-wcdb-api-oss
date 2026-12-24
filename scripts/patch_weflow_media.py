"""Media fixes for the pinned desktop app. All edits run on staged payloads."""

from pathlib import Path

HELPERS = Path(__file__).parent / "report"
CHAT = "dist/assets/ChatPage-CJsbIWhI.js"
DIGESTS = {CHAT: "89b4f10889dac41bcd923586a2e2f1770e486831dd40031b65d1faa15825d238"}


def replace(source, marker, replacement):
    if source.count(marker) != 1:
        raise ValueError("Unexpected media bundle near " + repr(marker[:95]))
    return source.replace(marker, replacement, 1)


def section(source, start, stop, new):
    if source.count(start) != 1:
        raise ValueError("Unexpected media section near " + repr(start))
    i = source.index(start)
    return source[:i] + new + source[source.index(stop, i) :]


def helper(name):
    return "\n" + (HELPERS / (name + ".js")).read_text()


def chat_main(source):
    source = replace(
        source,
        "else if(c===3&&s){let e=this.parseImageInfo(s);y=e.md5,",
        "else if(c===3){let e=this.parseImageInfo(s||'');"
        "y=e.md5||chatDatName(this.getRowField(i,['image_md5','imageMd5'])),",
    )
    source = replace(
        source,
        "parseImageDatNameFromRow(e){let t=",
        """parseImageDatNameFromRow(e){
        for(const field of ['image_dat_name','imageDatName','image_path','imagePath']){
          const id=chatDatName(e?.[field]);if(id)return id;
        }
        let t=""",
    )
    source = section(
        source,
        "let i=Buffer.from(r).toString(`utf-8`),a=/([0-9a-fA-F]{8,})",
        "}parseVideoFileNameFromRow(",
        "return chatDatName(Buffer.from(r).toString('utf8'),true)",
    )
    source = replace(
        source,
        "if(!c)return this.logError(`未找到DAT文件`",
        "return await chatReadVariants(this,e,r,c,async(c,alternate)=>{"
        "if(!c)return this.logError(`未找到DAT文件`",
    )
    source = replace(
        source,
        "let d=!!(e.force&&!u),f=this.findCachedOutputByDatPath(c,e.sessionId,d,r);",
        "let d=!!(e.force&&!u&&!alternate),f=this.findCachedOutputByDatPath(c,e.sessionId,d,r);",
    )
    source = replace(
        source,
        "localPath:k,isThumb:D})}catch(t){return this.logError(`解密失败`",
        "localPath:k,isThumb:D})})}catch(t){return this.logError(`解密失败`",
    )
    source = replace(
        source,
        "if(g&&Date.now()-g<this.datNameScanMissTtlMs)return null;",
        "if(!o?.refreshMiss&&g&&Date.now()-g<this.datNameScanMissTtlMs)return null;",
    )
    begin = source.index("async decryptImageInternal(e,n,r){")
    end = source.index("return await chatReadVariants(", begin)
    segment = source[begin:end]
    if segment.count("skipResolvedCache:!1") != 3:
        raise ValueError("Image resolution logic changed")
    source = (
        source[:begin]
        + segment.replace("skipResolvedCache:!1", "skipResolvedCache:!1,refreshMiss:e.force===true")
        + source[end:]
    )
    source = replace(
        source,
        "return!l.success||!l.localPath?{success:!1,error:l.error||`图片解密失败`}",
        "return!l.success||!l.localPath?{success:!1,error:l.error||`图片解密失败`,failureKind:l.failureKind}",
    )
    source = replace(
        source,
        "l.localPath.startsWith(`file://`)?l.localPath.replace(/^file:\\/\\//,``):l.localPath",
        "l.localPath.startsWith(`file://`)?require('node:url').fileURLToPath(l.localPath):l.localPath",
    )
    # Keep sensitive values out of diagnostic output, including when users opt into logs.
    source = replace(source, "{datPath:c,xorKey:h,hasAesKey:!!_}", "{hasAesKey:!!_}")
    # The existing container unwrapping pipeline can handle WXGF. The JS
    # reader previously rejected that media type before it reached the parser.
    source = replace(
        source,
        "if(t)return{data:e,ext:t,isWxgf:!1}}}catch(t){this.logError(`JS DAT",
        "if(t)return{data:e,ext:t,isWxgf:!1};"
        "if(chatIsWxgf(e))return{data:e,ext:'.wxgf',isWxgf:true}}}catch(t){this.logError(`JS DAT",
    )
    source = replace(
        source,
        "async convertHevcToJpg(e,n){if(!this.isOperationCurrent(n))return null;let r=this.getFfmpegPath();",
        """async convertHevcToJpg(e,n){
        if(!this.isOperationCurrent(n))return null;
        if(process.platform==='darwin'){
          const image=await chatFrameJpeg(e,()=>this.isOperationCurrent(n)).catch(()=>null);
          if(!this.isOperationCurrent(n))return null;
          if(image)return image;
        }
        let r=this.getFfmpegPath();""",
    )
    # Keep different resolution tiers in case a newly cached file later
    # becomes unavailable. Never remove a preview on a failed upgrade.
    source = replace(
        source,
        "this.removeDuplicateCacheCandidates(c,e.sessionId,w,r),this.cacheResolvedPaths(e,n,w,r)",
        "this.cacheResolvedPaths(e,n,w,r)",
    )
    source = replace(
        source,
        "this.removeThumbnailCacheFile(n,a,r),a)}collectHardlinkLookupMd5s",
        "a)}collectHardlinkLookupMd5s",
    )
    # Share the installed application's existing, configured local reader.
    # Keep configuration and decoding inside the image service. No additional
    # credentials, key search, alternate settings, IPC, or filesystem scans.
    pos = source.index("let p=this.getConfiguredImageKeys()", source.index("async decryptImageInternal("))
    stop = source.index("if(!this.isOperationCurrent(r))", pos)
    reader = source[pos:stop]
    reader = replace(reader, "return this.emitDecryptProgress(", "return e&&this.emitDecryptProgress(")
    reader = replace(reader, "this.logInfo(", "e&&this.logInfo(")
    reader = replace(reader, "),this.emitDecryptProgress(", "),e&&this.emitDecryptProgress(")
    reader = replace(
        reader, "let y=await this.tryDecryptDatWithNative(", "const image=await this.tryDecryptDatWithNative("
    )
    source = (
        source[:pos] + "const loaded=await this.readConfiguredPicture(c,e,n);"
        "if(loaded.failureKind)return loaded;let y=loaded.image;" + source[stop:]
    )
    source = replace(
        source,
        "async tryDecryptDatWithNative(e,t,n){",
        "async readConfiguredPicture(c,e,n){" + reader + "return {image}}"
        "async tryDecryptDatWithNative(e,t,n){",
    )
    return source + helper("chat-files") + helper("chat-frame")


def chat_view(source):
    source = replace(
        source,
        "dt.current=!0,n||(ze(!0),P(!1));try{if(t.imageMd5||t.imageDatName){",
        """dt.current=!0;n||(ze(true),P(false),Le(undefined),F(undefined));
        const failed=(result)=>{
          if(!n){const [title,detail]=chatImageFailure(result);P(true);Le(title);F(detail)}
          return {success:false}
        };
        let original;
        try{if(t.imageMd5||t.imageDatName){""",
    )
    source = section(
        source,
        ":(n||(P(!0),F(`路径无效`),Le(`decrypt_failed`)),{success:!1})}else!n&&i.error",
        "let i=await window.electronAPI.chat.getImageData(",
        """:failed({failureKind:'invalid'})}
        original=i;
        if(!chatNeedsMessageLookup(i))return failed(i)
        }""",
    )
    source = section(
        source,
        "n||(P(!0),F(`图片数据获取失败`),Le(`not_found`))",
        "finally{n||ze(!1),dt.current=!1}",
        "return failed(i?.error?i:original)}catch{return failed(original)}",
    )
    source = replace(
        source,
        "children:N?`解密失败`:`图片未解密`",
        "children:N?Ie||'图片无法显示':'点击加载图片'",
    )
    source = replace(
        source,
        "onError:()=>{tt.current=null,Ve(!1),P(!0),cn()}",
        """onError:()=>{tt.current=null;Ve(false);Bc.delete(k);P(true);
        Le('图片无法显示');F('缓存失效或格式不支持');cn()}""",
    )
    source = section(
        source,
        "console.info(`[UI] image decrypt click (force HD)`",
        "dn(!0)},[t.imageDatName",
        "",
    )
    source = replace(
        source,
        "if(!S||A||!t.imageMd5&&!t.imageDatName)return;let e=Ze.current;",
        "if(!S||A||(!t.imageMd5&&!t.imageDatName&&!t.localId))return;let e=Ze.current;",
    )
    source = replace(
        source,
        "!S||!st||A||Re||!t.imageMd5&&!t.imageDatName||at.current||(at.current=!0,",
        "!S||!st||A||Re||!t.imageMd5&&!t.imageDatName&&!t.localId||at.current===k||(at.current=k,",
    )
    source = replace(
        source,
        "ref:$e,src:A,alt:`图片`,className:`image-message",
        "ref:$e,src:A,alt:chatDisplaySource(A),className:`image-message",
    )
    return source + helper("chat-preview")


def moments_main(source):
    source = replace(
        source,
        "r.ipcMain.handle(`sns:getTimeline`,",
        "r.ipcMain.handle('sns:checkMedia', ((check)=>(event,action)=>check(event.sender,action))"
        "(makeMomentsChecker(oj,ej,(size,offset)=>oj.getMediaCheckPage(size,offset)))),r.ipcMain.handle(`sns:getTimeline`,",
    )
    source = replace(
        source,
        "console.error(`[SnsService] 图片解密失败: 原始mime=${c}, 解密后mime=${l}, key=${n}`)",
        "console.error('[SnsService] 无法识别图片格式')",
    )

    source = section(
        source, "QA=(e,t,n=!1)=>{if(!e)return e;let r=e.replace(", ",$A=(e,t=", "QA=momentsAddress"
    )
    source = replace(
        source,
        "return{success:!1,status:i.status,error:i.error}}async downloadImage",
        "return{success:!1,status:i.status,error:i.error,channel:momentsCDN(e)||'其他'}}async downloadImage",
    )
    source = replace(
        source,
        "o=(e.media||[]).map(e=>({url:QA(e.url,e.token,n),thumb:QA(e.thumb,e.thumbToken||e.token,!1)",
        "refs=momentsReferences(r,e.media),o=(e.media||[]).map((e,index)=>({"
        "...(refs[index]?.alternatives.length?{previewAlternatives:refs[index].alternatives}:{}),"
        "url:QA(e.url,e.token,n),thumb:QA(e.thumb,e.thumbToken||e.token,!1)",
    )
    source = replace(
        source,
        "getCacheFilePath(e){let n=o.default.createHash(",
        "getMediaCheckPage(size,offset){return B.getSnsTimeline(size,offset)}"
        "getCacheFilePath(e,folder){let n=o.default.createHash(",
    )
    source = replace(
        source,
        "(this.getSnsCacheDir(),`${n}${r}`)}migrateLegacyCacheFile",
        "(folder||this.getSnsCacheDir(),`${n}${r}`)}migrateLegacyCacheFile",
    )
    source = replace(
        source,
        "getMediaCheckPage(size,offset){",
        """async readSnsPhoto(file,account){
          const context=oD.createOperationContext();
          if(!context.accountDir||!oD.isOperationCurrent(context))return null;
          if(await require('node:fs/promises').realpath(context.accountDir)!==account||
              !oD.isOperationCurrent(context))return null;
          const loaded=await oD.readConfiguredPicture(file);
          return oD.isOperationCurrent(context)?loaded?.image?.data:null;
        }getMediaCheckPage(size,offset){""",
    )
    source = replace(
        source,
        "let i=await this.fetchAndDecryptImage(e,t,previousKey);if(i.success)",
        "let i=await momentsMatchedPhoto(this,e,$A).catch(()=>null)||"
        "await this.fetchAndDecryptImage(e,t,previousKey);if(i.success)",
    )
    # Keep the existing image and video handlers. Only change transport,
    # resource cleanup and filesystem writes.
    source = section(
        source,
        'let t=require("https"),o=new URL(e),s=require("fs"),c=s.createWriteStream(a),l=',
        "const raw = await (0,v.readFile)(a);",
        """const s=require('node:fs');
        const fail=cause=>r(momentsResponseError(cause));
        momentsReceive(e,{'User-Agent':'MicroMessenger Client',Accept:'*/*'},e=>{
          if(e.statusCode!==200&&e.statusCode!==206){
            e.destroy();r({success:false,status:e.statusCode,error:'HTTP '+e.statusCode});return
          }
          const c=s.createWriteStream(a,{flags:'wx',mode:0o600});
          let created=false;
          c.once('open',()=>{created=true});
          require('node:stream').pipeline(e,c,async error=>{
            if(error){
              if(created)await (0,v.unlink)(a).catch(()=>{});
              fail(error);return
            }
            try{
          """,
    )
    source = section(
        source,
        "});u.on(`error`,e=>{s.unlink(a,",
        "let r=[],o=e,s=e.headers[`content-encoding`];",
        """},fail)}catch(cause){r(momentsResponseError(cause))}}):new Promise(t=>{
        const a=require('node:zlib');
        momentsReceive(e,{'User-Agent':'MicroMessenger Client',Accept:'*/*',
          'Accept-Encoding':'gzip, deflate, br','Accept-Language':'zh-CN,zh;q=0.9'},e=>{
        if(e.statusCode!==200&&e.statusCode!==206){
          e.destroy();t({success:false,status:e.statusCode,error:'HTTP '+e.statusCode});return
        }""",
    )
    source = section(
        source,
        "o.on(`error`,e=>t({success:!1,error:e.message}))});c.on(`error`,e=>t({success:!1,error:e.message})),c.setTimeout",
        "isValidImageBuffer(e){",
        """o.on('error',cause=>t(momentsResponseError(cause)))},cause=>t(momentsResponseError(cause)))})}""",
    )
    source = replace(
        source,
        "o.on(`data`,e=>r.push(e))",
        "((stream)=>{let size=0;stream.on('data',chunk=>{"
        "if((size+=chunk.length)>64*1024*1024){"
        "stream.destroy(new Error('IMAGE_SIZE_EXCEEDED'));if(stream!==e)e.destroy();return}"
        "r.push(chunk)})})(o)",
    )
    source = replace(
        source,
        "try{await(0,v.writeFile)(i,s)}catch(e){console.warn(`[SnsService] 写入缓存失败: ${i}`,e)}",
        "try{await snsSaveVideo(i,s)}catch{console.warn('[SnsService] 图片缓存写入失败')}",
    )
    return (
        source
        + helper("moments-check")
        + helper("moments-transport")
        + helper("moments-sample")
        + helper("moments-cache")
        + helper("moments-copies")
        + helper("moments-photos")
        + helper("moments-references")
    )


def moments_preload(source):
    return replace(
        source,
        "sns:{getTimeline:",
        "sns:{checkMedia:action=>e.ipcRenderer.invoke('sns:checkMedia',action),getTimeline:",
    )


def moments_view(source):
    source = section(source, "async function snsRequestMedia(", "var y=n(`heart`", "")
    marker = "snsRequestMedia(F,e.url,I?void 0:e.key,I?void 0:e.previousKey,()=>t)"
    if source.count(marker) != 2:
        raise ValueError("Unexpected preview fallback chain")
    source = source.replace(
        marker,
        marker[:-1] + ",badPoster.current===e?[]:e.previewAlternatives);"
        "if(!t&&n?.success)previewSource.current=momentsDisplaySource(n,N,F===e.url)",
    )
    source = replace(
        source, "N=T(e.url),P=!!e.livePhoto,", "previewSource=(0,C.useRef)(''),N=T(e.url),P=!!e.livePhoto,"
    )
    source = replace(source, "},alt:``}):null,j&&", "},alt:previewSource.current}):null,j&&")
    source = replace(
        source,
        "disableRemotePlayback:!0,onLoadedMetadata:e=>{e.currentTarget.currentTime=.1}",
        "disableRemotePlayback:!0,onError:()=>R({invalid:true}),"
        "onLoadedMetadata:e=>{e.currentTarget.currentTime=.1}",
    )
    source = replace(
        source,
        "badPoster=(0,C.useRef)(null),F=",
        "explanation=(0,C.useRef)(''),badPoster=(0,C.useRef)(null),F=",
    )
    source = replace(
        source,
        "R=result=>{momentsRetryable(result)",
        "R=result=>{explanation.current=result?.detail||momentsStage(result);momentsRetryable(result)",
    )
    source = replace(
        source,
        'title:i+"，点击重试",',
        """title:(explanation.current||i)+"，点击重试","aria-description":explanation.current,""",
    )
    source = replace(
        source,
        '"aria-label":i+"，点击重试"',
        """"aria-label":i+"，点击重试"+(explanation.current&&explanation.current!==i?"（"+explanation.current+"）":"")""",
    )
    return source


def feed_view(source):
    source = replace(
        source,
        "className:`header-actions`,children:[(0,x.jsxs)(`div`,{className:`jump-calendar-anchor`",
        "className:`header-actions`,children:[(0,x.jsx)(MomentsCheckButton,{}),"
        "(0,x.jsxs)(`div`,{className:`jump-calendar-anchor`",
    )
    return source + helper("moments-check-view")
