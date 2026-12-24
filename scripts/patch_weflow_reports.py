#!/usr/bin/env python3
"""Stage the 6.3.1 report, timeline and macOS window fixes in a fresh directory.

The corresponding native library must be built from this checkout. Only
the specific 6.3.1 bundles used by the preceding local repairs are supported.
"""

import argparse
import json
from pathlib import Path

import patch_weflow_macos as macos
import patch_weflow_media as media
from patch_weflow_sns_thumbnail_urls import sha256, stage_resized_entries

HELPERS = Path(__file__).parent / "report"
MAIN = "dist-electron/main.js"
PRELOAD = "dist-electron/preload.js"
DB_WORKER = "dist-electron/wcdbWorker.js"
WORKER = "dist-electron/annualReportWorker.js"
FEED = "dist/assets/SnsPage-x2hOGQms.js"
DIALOG = "dist/assets/ContactSnsTimelineDialog-B9h7U6sl.js"
VIEW = "dist/assets/AnnualReportWindow-DsU1vrIE.js"
STYLE = "dist/assets/AnnualReportWindow-C_fkFdKM.css"
DIGESTS = {
    **macos.DIGESTS,
    **media.DIGESTS,
    PRELOAD: "00cb0643aaceb71da0a6176de8e7eadaf36c109d11ae0ddec4ab548ad37b6440",
    DB_WORKER: "78def51be80b435cb775c9b940d6679c76ad6c81bf5427f069556f76bcaca961",
    FEED: "0844534b23c612ebb0acdc23faf9834f6aeb38027ccaa99e56adac6e3d1bc6a8",
    MAIN: "220338ee8930a87b720ac0aebf4165758252cac57409094b936b99daa2f6bb02",
    WORKER: "65820b810ea912e66cf96a346510226bc15390ce8a5a7b58f8e6adcbdd1b2972",
    DIALOG: "098b23ea348cd7dbd6181ee2e23242ccf7b6844b284b29f697be7f4f8674e571",
    VIEW: "3f7001a6c50dae7f83c6b50e9735d681237056ad12ab579ca90d38f7a67b98fe",
    STYLE: "7dc6608f34d57ba709008101cd36dd3f26bab9061431d69d7eb7a87dfb0662b8",
}


def once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"Expected a unique marker: {old}")
    return source.replace(old, new, 1)


def section(source, start, stop, replacement):
    if source.count(start) != 1:
        raise ValueError(f"Bad section start: {start}")
    i = source.index(start)
    j = source.index(stop, i)
    return source[:i] + replacement + source[j:]


def patch_feed(source):
    source = section(
        source,
        "c,l=async(t,n,r)=>{if(i&&e){let i=[]",
        "let e=nn.current;if(e.length>0){let n=e[0].createTime",
        """cursor=momentsCursor(a,n?[]:nn.current),
            l=(size,from,to,offset=0)=>momentsPage((...args)=>window.electronAPI.sns.getTimeline(...args),
                size,offset,s,e,i,from,to,()=>gn.current);
            if(!n&&r==="newer"){""",
    )
    source = once(
        source,
        "return}else{let e=nn.current;e.length>0&&(c=e[e.length-1].createTime-1)}let u=await l(20,void 0,c);",
        "return}let u=await l(20,void 0,cursor.end,cursor.offset);if(gn.current)return;",
    )
    source = once(source, "if(e>0){let t=await l(1,e+1,void 0)", "if(a&&e>0){let t=await l(1,e+1,void 0)")
    source = once(
        source,
        "let e=[...nn.current,...u.timeline].sort(",
        "let seen=new Set(nn.current.map(p=>p.id)),fresh=u.timeline.filter(p=>!seen.has(p.id));"
        "if(!fresh.length){m(!1);return}let e=[...nn.current,...fresh].sort(",
    )
    # IndexedDB used to suppress every refresh once a contact had a count.
    # Bind the query and the write to the same account and generation. A
    # manual refresh also keeps the last good snapshot while the query runs.
    source = once(source, "l=t?{}:a?.counts||{}", "l=a?.counts||{}")
    source = section(
        source,
        "ar=(0,b.useCallback)(async(e,t)=>{let n=t?.force===!0,r=e.map(",
        ",or=(0,b.useCallback)(async e=>{let t=e?.forceCounts",
        """ar=(0,b.useCallback)(async(contacts,{scope,cached,force})=>{
            $(!0);
            const generation=++vn.current;
            const job=ye({sourcePage:"sns",title:"朋友圈联系人计数",detail:"正在核对朋友圈条数",cancelable:true});
            W.current=job;
            const result=await syncMomentsCounts(contacts,cached,{
                query:()=>window.electronAPI.sns.getUserPostCounts(force?{forceRefresh:true}:undefined),
                current:()=>generation===vn.current&&scope===fn.current,
                cancelled:()=>be(job),progress:O,update:D,sort:q,persist:counts=>oe(scope,counts)
            });
            if(W.current===job){
                W.current=null;
                y(job,result?.state||"canceled",{detail:result?.detail||"页面已刷新"});
            }
        },[q,$])""",
    )
    source = section(
        source,
        "let ce=new Set(h.filter(e=>e.postCountStatus===",
        "U.current===r&&(U.current=null),y(r,`completed`",
        "h.length>0&&ar(h,{scope:e,cached:l,force:t}),",
    )
    source = section(
        source,
        "hr=(0,b.useCallback)(()=>{At(!0),$(!0);let e=rn.current;",
        "Promise.allSettled([Q({reset:!0}),Z({force:!0}),or(",
        "hr=(0,b.useCallback)(()=>{At(!0),$(!0);",
    )
    source = once(
        source, "children:d.running?`朋友圈条数统计中", "children:d.message||(d.running?`朋友圈条数统计中"
    )
    source = once(source, "`朋友圈条数已统计 ${d.total}/${d.total}`", "`朋友圈条数已统计 ${d.resolved}/${d.total}`)")
    return source + "\n" + (HELPERS / "moments-page.js").read_text()


def patch_dialog(source):
    # Remove the old nickname-only accumulator. Use row offsets for both the
    # visible feed and ranking so page boundaries cannot skip same-second posts.
    source = section(source, ",ae=e=>{let t=new Map,n=new Map;for(let r of e)", ";function Q(", "")
    source = once(source, "Z=20,te=50,ne=15", "Z=20,te=100,ne=15")
    source = once(source, "e.likes.join(`、`)", "e.likes.map(momentLikeName).join(`、`)")
    source = once(source, "`${x}-${e.name}`", "`${x}-${e.key}`")
    source = once(
        source, "(0,C.useEffect)(()=>{R.current=s},[s]);let J=",
        "const cursor=(0,C.useRef)(0),paused=(0,C.useRef)(false),"
        "[pageFailed,setPageFailed]=(0,C.useState)(false);let J=",
    )
    source = section(
        source,
        "if(z.current)return;z.current=!0",
        ",X=(0,C.useCallback)(async e=>{let t=++V.current",
        """if(z.current&&!n)return;
        z.current=true;
        if(n){cursor.current=0;R.current=[];u(true);f(false);g(false)}
        else f(true);
        paused.current=false;setPageFailed(false);
        const r=++B.current;
        try {
          const page=await window.electronAPI.sns.getTimeline(Z,cursor.current,[e.username],"");
          if(r!==B.current)return;
          if(!page?.success||!Array.isArray(page.timeline))throw Error();
          const result=mergeMomentsPage({posts:R.current,offset:cursor.current},page.timeline,Z);
          cursor.current=result.offset;R.current=result.posts;paused.current=result.retry;
          c(result.posts);g(result.more);setPageFailed(result.retry);
        }catch{
          if(r===B.current){paused.current=true;setPageFailed(true);g(true)}
        }finally{
          if(r===B.current){z.current=false;u(false);f(false)}
        }},[])""",
    )
    source = once(source, "t.scrollHeight-t.scrollTop-t.clientHeight<=160&&$()",
                         "!paused.current&&t.scrollHeight-t.scrollTop-t.clientHeight<=160&&$()")
    source = once(source, "!l&&s.length===0&&", "!l&&!pageFailed&&s.length===0&&")
    source = once(source, "children:d?`正在加载...`:`加载更多`",
                         "children:d?'正在加载...':pageFailed?'重试加载':'加载更多'")
    source = section(
        source,
        "let e=[],r,a=!0;for(;a;){let o=await window.electronAPI.sns.getTimeline",
        "W.current[t]=",
        """let o=await loadMomentsRanks(
                       (size,offset)=>window.electronAPI.sns.getTimeline(size,offset,[t],"",undefined,undefined,true),te,
                       ()=>i===H.current,count=>{F(count);if(n===null)L(count)});
                     if(!o||i!==H.current)return;let s=o.totalPosts;""",
    )
    source = once(source, "W.current[t]={likes:o.likes", "W.current[t]={at:Date.now(),likes:o.likes")
    source = once(
        source,
        "if(r&&(n===null||r.totalPosts===n))",
        "if(r&&Date.now()-r.at<30000&&(n===null||r.totalPosts===n))",
    )
    source = once(
        source,
        "G&&(V.current+=1,H.current+=1,U.current=!1",
        "G&&(R.current=[],W.current=Object.create(null),V.current+=1,H.current+=1,U.current=!1",
    )
    source = once(
        source,
        "{reset:!0}))},[J,q,K,G])",
        "{reset:!0}));return ()=>{++B.current;++H.current;++V.current}},[J,q,K,G])",
    )
    # A completed scan is authoritative even when a stale count was passed
    # to the dialog or a slower per-contact count request is still in flight.
    source = once(
        source,
        "D(o.likes),k(o.comments),F(s),L(s),N(null)",
        "++V.current,b(!1),v(s),D(o.likes),k(o.comments),F(s),L(s),N(null)",
    )
    source = once(
        source,
        "children:[A&&(0,w.jsxs)(`div`,{className:`contact-sns-dialog-rank-loading`",
        'children:[!A&&!M&&P>0&&(0,w.jsx)("div",{className:"contact-sns-dialog-rank-loading",'
        'children:"已统计 "+P.toLocaleString()+" 条动态"}),'
        "A&&(0,w.jsxs)(`div`,{className:`contact-sns-dialog-rank-loading`",
    )
    # Only the timeline response can say whether there is a next page.
    source = once(source, "(0,C.useEffect)(()=>{_!==null&&s.length>=_&&g(!1)},[s.length,_]),", "")
    return source + "\n" + (HELPERS / "moments-ranking.js").read_text()


def patch_preview(source):
    # A feed with video posts should not fetch every full video to draw its
    # poster. Keep explicit preview and download actions on the original URL.
    source = once(
        source,
        "F=e.thumb||e.url,I=t===7,R=e=>{e!==404&&e!==410&&m.current<2?"
        "(m.current++,g(e=>e+1)):a(!0)}",
        "badPoster=(0,C.useRef)(null),F=badPoster.current===e?e.url:e.thumb||e.url,I=t===7,"
        "R=result=>{momentsRetryable(result)&&m.current<2?"
        "(m.current++,g(e=>e+1)):a(momentsPreviewError(result))}",
    )
    source = once(
        source,
        "if(N){M(!0);let n=await snsRequestMedia(e.url,e.thumb,",
        "if(N){M(!0);let n=await snsRequestMedia(F,e.url,",
    )
    source = once(source, "else R(n.status);M(!1)", "else R(n);M(!1)")
    source = once(source, ":R(n.status),P&&", ":R(n),P&&")
    source = once(
        source,
        "onError:()=>{!u&&!N&&R()}",
        """onError:()=>{
           if(u)return;
           if(e.url&&F!==e.url&&badPoster.current!==e){
             badPoster.current=e;y("");g(value=>value+1);
           }else R({invalid:true});
        }""",
    )
    source = once(
        source,
        "m.current=0,a(!1),g(e=>e+1)},title:`点击重试`",
        """m.current=0,badPoster.current=null,y(""),a(!1),g(e=>e+1)},title:i+"，点击重试",
        role:"button",tabIndex:0,"aria-label":i+"，点击重试",
        onKeyDown:event=>{if(event.key==="Enter"||event.key===" "){
          event.preventDefault();event.stopPropagation();event.currentTarget.click();
        }}""",
    )
    source = once(source, "children:`加载失败，点击重试`", 'children:i+"，点击重试"')
    return media.moments_view(source) + media.helper("moments-preview")


def patch_rank_transport(source, entry):
    # A single, strictly boolean last parameter opts into smaller responses.
    # Keep all the existing request filters and the normal feed/export shape.
    if entry == PRELOAD:
        return once(
            source,
            "getTimeline:(t,n,r,i,a,o)=>e.ipcRenderer.invoke(`sns:getTimeline`,t,n,r,i,a,o)",
            "getTimeline:(t,n,r,i,a,o,ranks)=>e.ipcRenderer.invoke(`sns:getTimeline`,t,n,r,i,a,o,ranks===true)",
        )
    if entry == DB_WORKER:
        source = once(
            source,
            "case`getSnsTimeline`:t=await L.getSnsTimeline(i.limit,i.offset,i.usernames,i.keyword,i.startTime,i.endTime);break;",
            "case`getSnsTimeline`:t=await L.getSnsTimeline(i.limit,i.offset,i.usernames,i.keyword,i.startTime,i.endTime);"
            "if(i.ranks===true)t=momentsRankPage(t);break;",
        )
        return source + "\n" + (HELPERS / "moments-projection.js").read_text()
    source = once(
        source,
        "`sns:getTimeline`,async(e,t,n,r,i,a,o)=>oj.getTimeline(t,n,r,i,a,o)",
        "`sns:getTimeline`,async(e,t,n,r,i,a,o,ranks)=>oj.getTimeline(t,n,r,i,a,o,ranks===true)",
    )
    source = once(
        source,
        "async getTimeline(e=20,t=0,n,r,i,a){let o=await B.getSnsTimeline(e,t,n,r,i,a);",
        "async getTimeline(e=20,t=0,n,r,i,a,ranks=false){let o=await B.getSnsTimeline(e,t,n,r,i,a,ranks);"
        "if(ranks===true)return o;",
    )
    return once(
        source,
        "async getSnsTimeline(e,t,n,r,i,a){return this.callWorker(`getSnsTimeline`,{limit:e,offset:t,",
        "async getSnsTimeline(e,t,n,r,i,a,ranks=false){return this.callWorker(`getSnsTimeline`,{ranks,limit:e,offset:t,",
    )


def patch_worker(source, main):
    # Main-process fallback and worker must agree. ExportStats.totalPosts
    # includes everyone, even if the current account never posted.
    summary = "se" if main else "W"
    source = once(
        source,
        "typeCounts:e.typeCounts,topLikers:",
        "receivedLikes:e.receivedLikes,givenLikes:e.givenLikes,typeCounts:e.typeCounts,topLikers:",
    )
    source = once(
        source,
        "Number(e.data.totalPosts||0)),typeCounts:",
        f"Number(e.data.myPosts??0)),receivedLikes:{summary}?.receivedLikes,"
        f"givenLikes:{summary}?.givenLikes,typeCounts:",
    )
    source = once(source, "`这段时间以来`", '"历史前半段"')
    source = once(source, "`去年的这个时候`", '"近 12 个月的前半段"')
    start, end = ("ie", "ae") if main else ("H", "re")
    source = once(
        source, f"{end}={start}+24*3600-1", end + "=Math.floor(new Date(e).setHours(24,0,0,0)/1e3)-1"
    )
    # Each side of the historical comparison is inclusive in the native API.
    source = once(
        source,
        ".getAggregateStats(l,r,0);if(i.success&&o.success",
        ".getAggregateStats(l,r+1,0);if(i.success&&o.success",
    )
    source = once(
        source,
        "new Date(e[0]).getTime()/1e3),n=Math.floor(new Date(e[e.length-1]).getTime()/1e3)",
        'new Date(e[0]+"T00:00:00").getTime()/1e3),n=Math.floor(new Date(e[e.length-1]+"T23:59:59").getTime()/1e3)',
    )
    flag, total = ("re", "_") if main else ("V", "v")
    source = once(
        source,
        "if(!" + flag + "){this.reportProgress(`计算连续聊天",
        "if(" + total + ">0&&!" + flag + "){this.reportProgress(`计算连续聊天",
    )
    if main:
        source = once(
            source,
            "async getUserPostCountsFromTimeline(){let e={},t=0;",
            """async getUserPostCountsFromTimeline(){
                       const grouped=await readMomentsCounts(B).catch(()=>null);
                       if(grouped)return grouped;
                       let e=Object.create(null),t=0;""",
        )
        source = section(
            source,
            "let e=[],r=d,f=!0;for(n?.({current:0,total:0,status:`正在加载朋友圈数据",
            "if(e.length===0)return{success:!0,filePath:``,postCount:0,mediaCount:0}",
            """n?.({current:0,total:0,status:"正在加载朋友圈数据..."});
            let {posts:e,reason:halt}=await readMomentsForExport(
              (size,offset)=>this.getTimeline(size,offset,s,l,u,d),_,
              count=>n?.({current:count,total:0,status:"已加载 "+count+" 条动态..."}));
            if(halt)return x(halt,e.length,0);""",
        )
        source += "\n" + (HELPERS / "moments-counts.js").read_text()
    return source


def patch_view(source):
    source = once(
        source,
        "children:`你的聊天开场大多由你发起。`",
        'children:i.socialInitiative.initiativeRate>50?"你开场的次数更多。":'
        'i.socialInitiative.initiativeRate<50?"对方开场的次数更多。":"你和对方开场的次数相同。"',
    )
    source = once(source, "`是你最常联系的人， 有`", "`是你最常主动联系的人，共有`")
    source = once(source, "`次，是你先忍不住敲响了对方的门`", '"次由你开场。"')
    source = once(
        source,
        "children:i.responseSpeed.fastestFriend}),` 回你的消息总是很快。`",
        'children:i.responseSpeed.fastestFriend})," 是你平均回复最快的人。"',
    )
    source = once(
        source,
        "i.responseSpeed.fastestTime,active:x===6}),`S`",
        'i.responseSpeed.fastestTime,active:x===6})," 秒"',
    )
    source = once(
        source,
        "children:[e.messageCount.toLocaleString(),` M`]",
        'children:[e.messageCount>0?e.messageCount.toLocaleString()+" 条":"—"]',
    )
    source = once(
        source,
        "children:`在深夜陪你聊天最多的人`",
        'children:i.midnightKing?"在深夜陪你聊天最多的人":"凌晨 0 至 6 时没有聊天记录"',
    )
    source = once(
        source,
        "title-time delay-1`,children:i.midnightKing?i.midnightKing.displayName:`00:00`",
        'title-time delay-1`,title:i.midnightKing?.displayName,children:i.midnightKing?.displayName||"—"',
    )
    source = once(
        source,
        "children:[`梦境之外，你与`,i.midnightKing?",
        "children:i.midnightKing&&[`梦境之外，你与`,i.midnightKing?",
    )
    source = once(source, "`今年似乎独自咽下了很多话。`", '"暂无双向聊天样本"')
    source = once(
        source,
        "`请相信，分别和孤独总会迎来终结，你终会遇到那个懂你的TA。`",
        '"双方各发至少 50 条消息后，才会比较收发比例。"',
    )
    source = once(source, "`缘分温柔地眷顾着你。`", '"暂无符合条件的好友"')
    source = once(
        source,
        "`这一年，所有重要的人都在，没有一次无疾而终的告别。`",
        '"前后两个时段的聊天量没有达到下降标准。"',
    )
    source = once(source, "`“这一天，你们留下了 `", '"这一天，你和好友共收发 "')
    source = once(
        source,
        "` 句话。`,(0,u.jsx)(`br`,{}),`好像要把积攒了很久的想念，一天全都说完。”`",
        '" 条消息。",(0,u.jsx)(`br`,{}),i.peakDay.topFriend?'
        '"其中与 "+i.peakDay.topFriend+" 聊了 "+i.peakDay.topFriendCount+" 条。":null',
    )
    source = once(
        source,
        "children:[`“`,X,`”`]",
        'title:X,"data-report-phrase":Array.from(X).length>5?"long":"short",children:X?["“",X,"”"]:"—"',
    )
    # The background connects particles pairwise. Bound work on large displays.
    source = once(
        source,
        "Math.max(36,Math.floor(e.width*e.height/15e3))",
        "Math.min(120,Math.max(36,Math.floor(e.width*e.height/15e3)))",
    )
    source = once(
        source,
        "c=Math.sqrt(o*o+s*s);if(c<150){let e=(1-c/150)*.15",
        "c=o*o+s*s;if(c<22500){let e=(1-Math.sqrt(c)/150)*.15",
    )
    return patch_layout(source)


def patch_layout(source):
    # Do not leave partially animated digits on a quick switch, or let
    # wheel events replace the scene while the exporter captures its pages.
    source = once(
        source,
        "if(!t){a.current=!1;return}if(a.current)return;",
        'if(!t||window.matchMedia("(prefers-reduced-motion: reduce)").matches){a.current=!1;i(n);return}if(a.current)return;',
    )
    source = once(
        source,
        "if(p||h||!i||x!==0)return;",
        'if(p||h||!i||x!==0||window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;',
    )
    source = once(source, "e=>{C||e===x||e<0||e>=11", "e=>{M||C||e===x||e<0||e>=11")
    source = once(source, "},[x,C,11])", "},[x,C,M])")
    source = once(source, "await B(),await z(1700),t.push(", "await waitForReportScene(n,e,B),t.push(")
    source = once(
        source,
        "onClick:()=>F(t)},t))",
        """role:"button",tabIndex:M?-1:0,
                  "aria-label":"第 "+(t+1)+" 页","aria-current":x===t?"page":undefined,
                  onKeyDown:e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();F(t)}},
                  onClick:()=>F(t)},t))""",
    )
    source = once(
        source,
        "i.socialInitiative.initiativeRate>50?",
        "i.socialInitiative.initiatedChats>i.socialInitiative.receivedChats?",
    )
    source = once(
        source,
        "i.socialInitiative.initiativeRate<50?",
        "i.socialInitiative.initiatedChats<i.socialInitiative.receivedChats?",
    )
    source = once(
        source,
        "`这一年，你说出了 `",
        'i.totalFriends>0?(i.year===0?"你与 ":"这一年，你与 ")+'
        'i.totalFriends.toLocaleString()+" 位好友共收发 ":"这段时间共收发 "',
    )
    source = once(
        source,
        "i.totalMessages.toLocaleString()}),` 句话。`",
        'i.totalMessages.toLocaleString()})," 条私聊消息。"',
    )
    source = once(source, "children:`词汇量太少，无法形成星云。`", 'children:"暂未发现重复发送的短语。"')
    source = once(source, "`你们之间收发的消息高达 `", '"发出与收到的消息数之比为 "')
    source = once(source, "` 的平衡率`", '" ∶ 1"')
    source = once(source, "` 天，聊到忘记了时间,`", '" 天保持联系。"')
    source = once(
        source,
        "`那些舍不得说再见的日夜，连成了最漫长的春天。`",
        'i.longestStreak.startDate+" 至 "+i.longestStreak.endDate',
    )
    source = once(
        source,
        "i.lostFriend.periodDesc,` /`",
        'i.lostFriend.periodDesc+" · "+i.lostFriend.earlyCount.toLocaleString()+" 条 → 后期"',
    )
    source = once(source, "active:x===8})}),`MESSAGES`", 'active:x===8})}),"条"')
    source = once(source, "children:`被动开场`", 'children:"对方先开场"')
    source = once(source, "`没有激起过火花。`", '"这段时间没有可统计的私聊记录。"')
    # Count all identified interactions, including contacts below the top ten.
    # Likes are grouped by the date of the post, not by a guessed interaction time.
    source = section(
        source,
        "children:[`“故事的最后，我们把这一切悄悄还给岁月`",
        "]})]})}),(0,u.jsxs)(`div`,{className:`btn-wrap`",
        '''children:[Number.isFinite(i.snsStats?.receivedLikes)&&Number.isFinite(i.snsStats?.givenLikes)
                       ?(0,u.jsxs)("div",{className:"moment-summary",children:[
                         (0,u.jsxs)("span",{children:["收到 ",(0,u.jsx)("strong",{children:i.snsStats.receivedLikes.toLocaleString()})," 个赞"]}),
                         (0,u.jsxs)("span",{children:["给好友点了 ",(0,u.jsx)("strong",{children:i.snsStats.givenLikes.toLocaleString()})," 个赞"]}),
                         (0,u.jsx)("small",{children:"按本机可识别的朋友圈发帖时间统计，不含自赞"})]})
                       :"本机暂无可统计的朋友圈互动。"''',
    )
    # Align labels around the marker instead of pointing May and July at each other.
    source = section(
        source,
        "let n=t/11*100,r=t%2==0,",
        "return(0,u.jsxs)(`div`,{className:`reveal-wrap float-el`",
        """let n=(t+.5)/12*100,r=t%2==0,a=13+Math.sin(t*1.5)*3,
                        o={left:"-6.25vw",alignItems:"center",textAlign:"center"};""",
    )
    source = once(
        source,
        "flexDirection:`column`,width:`20vw`},children:[(0,u.jsx)(`div`,{className:`mono num-display`",
        'flexDirection:"column",width:"12.5vw"},title:e.displayName,children:[(0,u.jsx)(`div`,{className:`mono num-display`',
    )
    for key in ("mutualFriend.displayName", "longestStreak.friendName", "lostFriend.displayName"):
        source = once(source, "children:i." + key, "title:i." + key + ",children:i." + key)
    # Reserve a separate cell per phrase. Long phrases wrap, short phrases
    # keep the floating motion and frequency hierarchy of the original.
    source = once(
        source,
        "id:`scene-9`,children:",
        """id:"scene-9",style:{"--phrases":Math.min(12,i.topPhrases?.length||1)},children:""",
    )
    source = section(
        source,
        "i.topPhrases.slice(0,12).map((e,t)=>{let n=[",
        "e.phrase+t)}),",
        """i.topPhrases.slice(0,12).map((e,t)=>{
                        const size=Array.from(e.phrase).length;
                        return (0,u.jsx)("div",{
                          className:"word-burst", title:e.phrase+" · "+e.count+" 次",
                          "data-count":e.count+" 次",
                          style:{"--units":Math.max(3,Math.ceil(size/2)),
                            "--size":(t===0?6.6:t<4?4.1:t<8?3.2:2.7)+"vw",
                            "--target-op":Math.max(.75,1-t*.022),
                            transitionDelay:(t*.055)+"s"},
                          children:(0,u.jsx)("span",{className:"float-el",
                            style:{animationDelay:-(t%4)*.65+"s"},children:e.phrase})},""",
    )
    source = once(
        source,
        "className:`reveal-wrap`,style:{position:`absolute`,top:`45vh`,left:`50vw`",
        'className:"reveal-wrap report-summary",style:{position:`absolute`,top:`45vh`,left:`50vw`',
    )
    source = once(
        source,
        "children:A})})]})]})]})}export{f as default}",
        'children:A==="SAVED TO DEVICE"?"已保存":M?"正在导出…":"导出报告图片"})})]})]})]})}export{f as default}',
    )
    if source.count("active:x===") != 7:
        raise ValueError("Unexpected number of animated counters")
    source = source.replace("active:x===", "active:!M&&x===")
    return source + "\n" + (HELPERS / "report-capture.js").read_text()


def patch(payload, entry):
    if sha256(payload) != DIGESTS[entry]:
        raise ValueError(f"Unrecognized 6.3.1 entry: {entry}")
    source = payload.decode()
    if entry == FEED:
        source = media.feed_view(patch_feed(source))
    elif entry == media.CHAT:
        source = media.chat_view(source)
    elif entry == DIALOG:
        source = patch_preview(patch_dialog(source))
    elif entry in (MAIN, WORKER):
        source = patch_worker(source, entry == MAIN)
        if entry == MAIN:
            source = macos.patch_main(patch_rank_transport(source, entry))
            source = media.moments_main(media.chat_main(source))
    elif entry in (PRELOAD, DB_WORKER):
        source = patch_rank_transport(source, entry)
        if entry == PRELOAD:
            source = media.moments_preload(source)
    elif entry == macos.SHELL:
        source = macos.patch_shell(source)
    elif entry == macos.SHELL_CSS:
        source += "\n" + (HELPERS / "macos.css").read_text()
        source += "\n" + (HELPERS / "moments-check.css").read_text()
    elif entry == macos.DUAL:
        source = macos.patch_back_button(source)
    elif entry == VIEW:
        source = macos.patch_back_button(patch_view(source))
    elif entry == STYLE:
        source += "\n" + (HELPERS / "report.css").read_text()
    return source.encode()


def stage(app, output, check=False):
    contents = app / "Contents"
    edits = {name: lambda data, name=name: patch(data, name) for name in DIGESTS}
    return stage_resized_entries(
        contents / "Resources/app.asar", contents / "Info.plist", output, edits, check
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, default=Path("/Applications/WeFlow.app"))
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if not args.check and not args.output_dir:
        parser.error("--output-dir is required unless --check is used")
    print(json.dumps(stage(args.app, args.output_dir, args.check), indent=2))
