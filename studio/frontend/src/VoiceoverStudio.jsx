import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { studioFetch } from "./studioApi.js";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { AudioLines, Download, LoaderCircle, Mic2, ShieldCheck, Sparkles, Trash2, Volume2, Play, Square } from "lucide-react";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
function audioFileSlug(value, fallback = "sanatan-voiceover") {
  return String(value || "").normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 64) || fallback;
}
function audioFileStamp() {
  const d=new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}_${String(d.getHours()).padStart(2,"0")}-${String(d.getMinutes()).padStart(2,"0")}-${String(d.getSeconds()).padStart(2,"0")}`;
}
function nvidiaVoiceGender(name) {
  const parts=String(name||"").toLowerCase().split(/[.\\-_]/);
  if(parts.includes("female"))return "Female";
  if(parts.includes("male"))return "Male";
  return "Unknown";
}

const voices = [
  ["Zephyr","Bright · clear"],["Puck","Upbeat · lively"],["Charon","Informative · deep"],["Kore","Firm · confident"],
  ["Fenrir","Excitable · energetic"],["Leda","Youthful · warm"],["Orus","Firm · steady"],["Aoede","Breezy · expressive"],
  ["Callirrhoe","Easy-going · natural"],["Autonoe","Bright · gentle"],["Enceladus","Breathy · soft"],["Iapetus","Clear · measured"],
  ["Umbriel","Easy-going · calm"],["Algieba","Smooth · rich"],["Despina","Smooth · friendly"],["Erinome","Clear · gentle"],
  ["Algenib","Gravelly · textured"],["Rasalgethi","Informative · mature"],["Laomedeia","Upbeat · warm"],["Achernar","Soft · clear"],
  ["Alnilam","Firm · resonant"],["Schedar","Even · composed"],["Gacrux","Mature · warm"],["Pulcherrima","Forward · bright"],
  ["Achird","Friendly · natural"],["Zubenelgenubi","Casual · relaxed"],["Vindemiatrix","Gentle · melodic"],["Sadachbia","Lively · expressive"],
  ["Sadaltager","Knowledgeable · calm"],["Sulafat","Warm · smooth"]
];


function encodePcmWav(buffer) {
  const channels=buffer.numberOfChannels, rate=buffer.sampleRate, frames=buffer.length;
  const bytesPerSample=2, blockAlign=channels*bytesPerSample, dataSize=frames*blockAlign;
  const out=new ArrayBuffer(44+dataSize), view=new DataView(out);
  const write=(offset,str)=>{for(let i=0;i<str.length;i++)view.setUint8(offset+i,str.charCodeAt(i));};
  write(0,"RIFF");view.setUint32(4,36+dataSize,true);write(8,"WAVE");write(12,"fmt ");
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);
  view.setUint32(24,rate,true);view.setUint32(28,rate*blockAlign,true);view.setUint16(32,blockAlign,true);
  view.setUint16(34,16,true);write(36,"data");view.setUint32(40,dataSize,true);
  let offset=44;
  for(let i=0;i<frames;i++)for(let ch=0;ch<channels;ch++){
    const sample=Math.max(-1,Math.min(1,buffer.getChannelData(ch)[i]));
    view.setInt16(offset,sample<0?sample*0x8000:sample*0x7fff,true);offset+=2;
  }
  return new Blob([out],{type:"audio/wav"});
}
async function renderVoiceEffect(dataUrl,preset,intensity=1) {
  const response=await fetch(dataUrl);
  if(!response.ok)throw new Error("Could not read the source audio.");
  const sourceBytes=await response.arrayBuffer();
  const AudioCtx=window.AudioContext||window.webkitAudioContext;
  if(!AudioCtx||!window.OfflineAudioContext)throw new Error("Local audio effects need a recent version of Chrome.");
  const decoder=new AudioCtx();
  try {
    const decoded=await decoder.decodeAudioData(sourceBytes.slice(0));
    const settings={
      clean:{label:"Natural / Clean",cents:0,filter:"peaking",freq:180,db:0,echo:0,reverb:0,drive:0},
      deep:{label:"Deep powerful voice",cents:-260,filter:"lowshelf",freq:180,db:5,echo:0,reverb:0,drive:0},
      child:{label:"Child voice",cents:90,filter:"highshelf",freq:3200,db:1.5,echo:0,reverb:0,drive:0},
      girl_voice:{label:"Girl voice",cents:65,filter:"peaking",freq:2800,db:1,echo:0,reverb:0,drive:0},
      boy_voice:{label:"Boy voice",cents:35,filter:"peaking",freq:2100,db:1,echo:0,reverb:0,drive:0},
      kid:{label:"Kid",cents:125,filter:"highshelf",freq:3600,db:2,echo:0,reverb:0,drive:0},
      chipmunk:{label:"Chipmunk",cents:850,filter:"highshelf",freq:4200,db:2,echo:0,reverb:0,drive:0},
      bee:{label:"Bee",cents:520,filter:"peaking",freq:1700,db:3,echo:0.03,reverb:0,drive:0.02},
      telephone:{label:"Telephone",cents:0,filter:"bandpass",freq:1450,db:0,echo:0,reverb:0,drive:0},
      helium:{label:"Helium",cents:720,filter:"highshelf",freq:3000,db:1,echo:0,reverb:0,drive:0},
      hexafluoride:{label:"Hexa Fluoride",cents:-520,filter:"lowshelf",freq:300,db:3,echo:0,reverb:0,drive:0},
      underwater:{label:"Under water",cents:-80,filter:"lowpass",freq:720,db:0,echo:0.08,reverb:0.12,drive:0},
      fast:{label:"Fast",cents:0,speed:1.35,filter:"peaking",freq:180,db:0,echo:0,reverb:0,drive:0},
      slow:{label:"Slow",cents:0,speed:0.78,filter:"peaking",freq:180,db:0,echo:0,reverb:0,drive:0},
      karaoke:{label:"Karaoke",cents:0,filter:"peaking",freq:180,db:0,echo:0,reverb:0,drive:0},
      bass_booster:{label:"Bass Booster",cents:0,filter:"lowshelf",freq:120,db:9,echo:0,reverb:0,drive:0},
      bass:{label:"Bass",cents:0,filter:"lowshelf",freq:100,db:7,echo:0,reverb:0,drive:0},
      mid:{label:"Mid",cents:0,filter:"peaking",freq:1100,db:6,echo:0,reverb:0,drive:0},
      music:{label:"Music bed",cents:0,filter:"peaking",freq:180,db:0,echo:0,reverb:0,drive:0},
      monster:{label:"Monster",cents:-340,filter:"lowshelf",freq:150,db:7,echo:0.12,reverb:0.18,drive:0.18},
      cave:{label:"Cave",cents:0,filter:"peaking",freq:500,db:1,echo:0.42,reverb:0.55,drive:0},
      alien:{label:"Alien",cents:240,filter:"bandpass",freq:1250,db:2,echo:0.18,reverb:0.12,drive:0.08},
      giant:{label:"Giant",cents:-470,filter:"lowshelf",freq:130,db:8,echo:0.08,reverb:0.2,drive:0.08},
      devil:{label:"Devil",cents:-560,filter:"lowshelf",freq:160,db:8,echo:0.2,reverb:0.3,drive:0.2},
      death:{label:"Death",cents:-680,filter:"lowpass",freq:900,db:5,echo:0.3,reverb:0.38,drive:0.12},
      radio:{label:"Radio",cents:0,filter:"bandpass",freq:1650,db:0,echo:0.015,reverb:0,drive:0.08},
      sage:{label:"Elderly sage",cents:0,filter:"peaking",freq:260,db:1.5,echo:0,reverb:0,drive:0},
      divine:{label:"Divine echo",cents:0,filter:"highshelf",freq:3800,db:2,echo:0.32,reverb:0.38,drive:0}
    };
    const cfg=settings[preset]||settings.clean, amount=Math.max(0,Math.min(1.5,Number(intensity)||1));
    const speed=cfg.speed||1;
    const playbackRate=speed*Math.pow(2,(cfg.cents*amount)/1200);
    const rate=decoded.sampleRate;
    const tail=(cfg.echo+cfg.reverb)>0?2.0:0.15;
    const outputFrames=Math.ceil((decoded.duration/playbackRate+tail)*rate);
    const offline=new OfflineAudioContext(Math.max(1,Math.min(2,decoded.numberOfChannels)),outputFrames,rate);
    const src=offline.createBufferSource();src.buffer=decoded;src.playbackRate.value=speed;
    const filter=offline.createBiquadFilter();filter.type=cfg.filter;filter.frequency.value=cfg.freq;filter.Q.value=cfg.filter==="bandpass"?0.75:0.85;filter.gain.value=cfg.db*amount;
    const level=offline.createGain();level.gain.value=0.88;
    src.detune.value=cfg.cents*amount;
    src.connect(filter);filter.connect(level);
    let last=level;
    if(cfg.drive){
      const shaper=offline.createWaveShaper(), curve=new Float32Array(65536), drive=cfg.drive*amount;
      for(let i=0;i<curve.length;i++){const x=i*2/(curve.length-1)-1;curve[i]=Math.tanh(x*(1+drive*14))/Math.tanh(1+drive*14);}
      shaper.curve=curve;shaper.oversample="2x";last.connect(shaper);last=shaper;
    }
    last.connect(offline.destination);
    if(cfg.echo){
      const delay=offline.createDelay(1.2);delay.delayTime.value=0.27;
      const feedback=offline.createGain();feedback.gain.value=Math.min(0.42,cfg.echo*0.75*amount);
      const wet=offline.createGain();wet.gain.value=cfg.echo*amount;
      last.connect(delay);delay.connect(wet);wet.connect(offline.destination);
      delay.connect(feedback);feedback.connect(delay);
    }
    if(cfg.reverb){
      const length=Math.floor(rate*(preset==="demon"?1.8:2.4));
      const impulse=offline.createBuffer(2,length,rate);
      for(let ch=0;ch<2;ch++){const data=impulse.getChannelData(ch);for(let i=0;i<length;i++){const fade=Math.pow(1-i/length,preset==="divine"?2.4:3.5);data[i]=(Math.random()*2-1)*fade*(ch===0?1:0.92);}}
      const convolver=offline.createConvolver();convolver.buffer=impulse;
      const wet=offline.createGain();wet.gain.value=cfg.reverb*amount*0.48;
      last.connect(convolver);convolver.connect(wet);wet.connect(offline.destination);
    }
    src.start(0);
    const rendered=await offline.startRendering();
    return URL.createObjectURL(encodePcmWav(rendered));
  } finally { await decoder.close(); }
}

export default function VoiceoverStudio() {
  const [textValue,setTextValue]=useState("");
  const [language,setLanguage]=useState("Hindi");
  const [gender,setGender]=useState("None");
  const [voice,setVoice]=useState("Charon");
  const [voiceProvider,setVoiceProvider]=useState("gemini");
  const [nvidiaVoices,setNvidiaVoices]=useState([]);
  const [nvidiaVoiceStatus,setNvidiaVoiceStatus]=useState("");
  const [nvidiaReferenceFile,setNvidiaReferenceFile]=useState(null);
  const [nvidiaReferenceProfile,setNvidiaReferenceProfile]=useState("Baby Girl");
  const [nvidiaZeroShotStatus,setNvidiaZeroShotStatus]=useState("Checking NVIDIA ZeroShot configuration…");
  const [driveVoiceProfiles,setDriveVoiceProfiles]=useState([]);
  const [selectedDriveVoiceProfile,setSelectedDriveVoiceProfile]=useState("");
  const [driveVoiceSaving,setDriveVoiceSaving]=useState(false);
  const [driveVoiceMessage,setDriveVoiceMessage]=useState("");
  const [voicePersona,setVoicePersona]=useState("natural");
  const [savedCharacterProfiles,setSavedCharacterProfiles]=useState([]);
  const [characterProfileName,setCharacterProfileName]=useState("");
  const [selectedCharacterProfile,setSelectedCharacterProfile]=useState("");
  const [delivery,setDelivery]=useState("documentary");
  const [pace,setPace]=useState("measured");
  const [emotion,setEmotion]=useState("warm");
  const [accent,setAccent]=useState("Indian Hindi");
  const [audioUrl,setAudioUrl]=useState("");
  const [effectPreset,setEffectPreset]=useState("clean");
  const [effectIntensity,setEffectIntensity]=useState("1");
  const [effectBusy,setEffectBusy]=useState(false);
  const [effectAudioUrl,setEffectAudioUrl]=useState("");
  const [effectError,setEffectError]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [voicePreviewBusy,setVoicePreviewBusy]=useState(false);
  const [voicePreviewUrl,setVoicePreviewUrl]=useState("");
  const [voicePreviewName,setVoicePreviewName]=useState("");
  const [cloneFile,setCloneFile]=useState(null);
  const [cloneTranscript,setCloneTranscript]=useState("");
  const [cloneText,setCloneText]=useState("");
  const [clonePronunciationRules,setClonePronunciationRules]=useState("");
  const [pronunciationPreview,setPronunciationPreview]=useState(null);
  const [pronunciationPreviewBusy,setPronunciationPreviewBusy]=useState(false);
  const [cloneSpeed,setCloneSpeed]=useState("0.95");
  const [cloneConsent,setCloneConsent]=useState(false);
  const [cloneBusy,setCloneBusy]=useState(false);
  const [cloneError,setCloneError]=useState("");
  const [cloneMessage,setCloneMessage]=useState("");
  const [cloneAudioUrl,setCloneAudioUrl]=useState("");
  const [cloneAudioBase64,setCloneAudioBase64]=useState("");
  const [cloneAudioMime,setCloneAudioMime]=useState("audio/wav");
  const [cloneEffectAudioUrl,setCloneEffectAudioUrl]=useState("");
  const [cloneEffectBusy,setCloneEffectBusy]=useState(false);
  const [cloneEffectError,setCloneEffectError]=useState("");
  const [cloneVoiceId,setCloneVoiceId]=useState("");
  const [cloneVoices,setCloneVoices]=useState([]);
  const [cloneVoiceName,setCloneVoiceName]=useState("My Sanatan Voice");
  const [cloneProfileLoading,setCloneProfileLoading]=useState(false);
  const [cloneDeleteBusy,setCloneDeleteBusy]=useState(false);
  const [accessToken,setAccessToken]=useState("");
  const [accessInput,setAccessInput]=useState("");
  const [accessUnlocked,setAccessUnlocked]=useState(false);
  const [accessStorageReady,setAccessStorageReady]=useState(false);

  useEffect(()=>{
    if(voiceProvider!=="nvidia_zeroshot")return;
    let active=true;
    studioFetch(API+"/api/voiceover/nvidia/profiles").then(async response=>{
      const data=await response.json();if(!response.ok)throw new Error(data.detail||"Could not load saved Drive voice profiles.");
      if(active){setDriveVoiceProfiles(data.profiles||[]);if(data.profiles?.length)setSelectedDriveVoiceProfile(data.profiles[0].profile_name);}
    }).catch(e=>{if(active)setDriveVoiceMessage(e.message||"Could not load saved Drive profiles.");});
    return ()=>{active=false;};
  },[voiceProvider]);

  useEffect(()=>{
    if(voiceProvider!=="nvidia_zeroshot")return;
    let active=true;
    studioFetch(API+"/api/voiceover/nvidia/zeroshot/status").then(async response=>{
      const data=await response.json();if(!response.ok)throw new Error(data.detail||"Could not check NVIDIA ZeroShot.");
      if(active)setNvidiaZeroShotStatus(data.configured?"Endpoint and NVIDIA keys configured. Access will be checked on first synthesis.":"Not configured yet: NVIDIA ZeroShot access approval and endpoint URL are required.");
    }).catch(error=>{if(active)setNvidiaZeroShotStatus(error.message||"Could not check NVIDIA ZeroShot configuration.");});
    return ()=>{active=false;};
  },[voiceProvider]);

  useEffect(()=>{
    if(voiceProvider!=="nvidia")return;
    let active=true;
    setNvidiaVoiceStatus("Loading NVIDIA Magpie voice catalog…");
    studioFetch(API+"/api/voiceover/nvidia/voices")
      .then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.detail||"Could not load NVIDIA voices.");
        const catalog=data.catalog||{};
        const found=Object.values(catalog).flatMap(entry=>(Array.isArray(entry?.voices)?entry.voices:[]))
          .filter(name=>typeof name==="string")
          .map(name=>{
            const parts=name.split(".");
            const locale=(parts.find(part=>/^[A-Z]{2}-[A-Z]{2}$/.test(part))||"").toLowerCase();
            const speaker=parts[parts.findIndex(part=>/^[A-Z]{2}-[A-Z]{2}$/.test(part))+1]||name;
            const emotion=parts.length>3?parts.slice(3).join(" "):"Default";
            return {name,locale,speaker,emotion};
          });
        if(!found.length)throw new Error("NVIDIA returned an empty voice catalog.");
        if(active){setNvidiaVoices(found);setVoice(current=>found.some(v=>v.name===current)?current:(found.find(v=>v.locale==="hi-in")||found[0]).name);setNvidiaVoiceStatus(found.length+" live Magpie voices loaded. Showing voices for the selected language.");}
      }).catch(error=>{if(active)setNvidiaVoiceStatus(error.message||"NVIDIA voice catalog unavailable.");});
    return ()=>{active=false;};
  },[voiceProvider]);

  useEffect(()=>{
    try {
      const saved=JSON.parse(localStorage.getItem("sanatan_voice_character_profiles")||"[]");
      if(Array.isArray(saved))setSavedCharacterProfiles(saved.filter(item=>item&&typeof item.name==="string"&&item.settings));
    } catch { setSavedCharacterProfiles([]); }
  },[]);
  useEffect(()=>{
    try { localStorage.setItem("sanatan_voice_character_profiles",JSON.stringify(savedCharacterProfiles)); }
    catch { /* Keep the current session usable if browser storage is unavailable. */ }
  },[savedCharacterProfiles]);
  function saveCharacterProfile(){
    const name=characterProfileName.trim();
    if(!name)return;
    const profile={id:globalThis.crypto?.randomUUID?.()||String(Date.now()),name,settings:{voiceProvider,gender,language,voice,voicePersona,delivery,pace,emotion,accent}};
    setSavedCharacterProfiles(current=>[...current.filter(item=>item.name.toLowerCase()!==name.toLowerCase()),profile].slice(-30));
    setSelectedCharacterProfile(profile.id);setMessage("Character profile saved on this device.");
  }
  function loadCharacterProfile(id){
    const profile=savedCharacterProfiles.find(item=>item.id===id);
    if(!profile)return;
    const p=profile.settings||{};
    setVoiceProvider(p.voiceProvider||"gemini");setGender(p.gender||"Male");setLanguage(p.language||"Hindi");setVoice(p.voice||"Charon");
    setVoicePersona(p.voicePersona||"natural");setDelivery(p.delivery||"documentary");
    setPace(p.pace||"measured");setEmotion(p.emotion||"warm");setAccent(p.accent||"Indian Hindi");
    setSelectedCharacterProfile(id);setVoicePreviewUrl("");setAudioUrl("");setEffectAudioUrl("");
    setMessage("Loaded character profile: "+profile.name);
  }
  function deleteCharacterProfile(){
    if(!selectedCharacterProfile)return;
    setSavedCharacterProfiles(current=>current.filter(item=>item.id!==selectedCharacterProfile));
    setSelectedCharacterProfile("");setMessage("Character profile removed from this device.");
  }

  useEffect(()=>{
    let active=true;
    (async()=>{
      try{
        let saved=Capacitor.isNativePlatform()?await SecureStorage.getItem("sanatan_voice_access_token"):localStorage.getItem("sanatan_voice_access_token");
        if(!saved){const legacy=sessionStorage.getItem("sanatan_voice_access_token");if(legacy){saved=legacy;if(Capacitor.isNativePlatform())await SecureStorage.setItem("sanatan_voice_access_token",legacy);else localStorage.setItem("sanatan_voice_access_token",legacy);}}
        if(active&&saved){setAccessInput(saved);setAccessToken(saved);}
      }catch(error){if(active)setCloneError("Could not read the saved secure access key. Please enter it once again.");}
      finally{if(active)setAccessStorageReady(true);}
    })();
    return ()=>{active=false;};
  },[]);

  useEffect(()=>{
    let active=true;
    if(!accessStorageReady)return ()=>{active=false;};
    if(!accessToken){setCloneProfileLoading(false);setAccessUnlocked(false);return ()=>{active=false;};}
    setCloneProfileLoading(true);
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),20000);
    fetch(API+"/api/voiceclone/profiles",{headers:{"X-Studio-Access-Token":accessToken},signal:controller.signal})
      .then(async response=>{
        let data={};
        try{data=await response.json();}catch{throw new Error("Studio server returned an unreadable response. Please retry.");}
        if(!response.ok)throw new Error(data.detail||"Could not load saved voice profile.");
        if(active)setAccessUnlocked(true);
        if(active&&data.storage_ready===false)setCloneError("Persistent database is not connected in Render yet. Connect PostgreSQL before creating or saving your voice clone.");
        if(active&&Array.isArray(data.voices)&&data.voices.length){
          setCloneVoices(data.voices);
          setCloneVoiceId(data.voices[0].id);
          setCloneVoiceName(data.voices[0].name||"My Sanatan Voice");
          setCloneMessage(data.voices.length+" saved voice profile(s) ready. Choose one or upload another voice to add it.");
        }
        if(active&&(!Array.isArray(data.voices)||!data.voices.length)&&data.storage_ready===true)setCloneMessage("No saved voice profile yet. Upload a voice sample to create one.");
      })
      .catch(error=>{if(active){setAccessUnlocked(false);setCloneError(error.name==="AbortError"?"Studio server did not respond within 20 seconds. Check Render service status and try again.":(error.message||"Could not load saved voice profile."));}})
      .finally(()=>{clearTimeout(timeout);if(active)setCloneProfileLoading(false);});
    return ()=>{active=false;};
  },[accessToken,accessStorageReady]);

  async function unlockVoiceStudio(){
    const value=accessInput.trim();
    if(!value)return;
    try{
      if(Capacitor.isNativePlatform())await SecureStorage.setItem("sanatan_voice_access_token",value);
      else localStorage.setItem("sanatan_voice_access_token",value);
      sessionStorage.removeItem("sanatan_voice_access_token");
      setCloneError("");setCloneMessage("");setCloneProfileLoading(true);setAccessToken(value);
    }catch(error){setCloneError("Secure storage could not save the key. Please try again.");}
  }

  async function deleteSelectedClone(){
    if(!cloneVoiceId||cloneDeleteBusy)return;
    const selected=cloneVoices.find(item=>item.id===cloneVoiceId);
    if(!selected)return;
    if(!window.confirm(`“${selected.name}” ko Sonex account aur Studio dono se permanently delete kar dein? Isse undo nahi kiya ja sakta.`))return;
    setCloneDeleteBusy(true);setCloneError("");setCloneMessage("");
    try{
      const response=await fetch(API+`/api/voiceclone/profiles/${encodeURIComponent(cloneVoiceId)}`,{method:"DELETE",headers:{"X-Studio-Access-Token":accessToken}});
      const data=await response.json();
      if(!response.ok)throw new Error(data.detail||"Could not delete saved voice.");
      const remaining=cloneVoices.filter(item=>item.id!==cloneVoiceId);
      setCloneVoices(remaining);
      setCloneVoiceId(remaining[0]?.id||"");
      setCloneVoiceName(remaining[0]?.name||"My Sanatan Voice");
      setCloneFile(null);
      setCloneMessage(data.message||"Voice permanently deleted from Sonex and removed from Studio.");
    }catch(error){setCloneError(error.message||"Could not delete saved voice.");}
    finally{setCloneDeleteBusy(false);}
  }
  async function previewPronunciation(){
    if(!cloneText.trim())return;
    setPronunciationPreviewBusy(true);setCloneError("");setPronunciationPreview(null);
    try{
      const response=await fetch(API+"/api/voiceclone/pronunciation-preview",{
        method:"POST",
        headers:{"Content-Type":"application/json","X-Studio-Access-Token":accessToken},
        body:JSON.stringify({text:cloneText,pronunciation_rules:clonePronunciationRules})
      });
      const data=await response.json();
      if(!response.ok)throw new Error(data.detail||"Could not preview pronunciation rules.");
      setPronunciationPreview(data);
    }catch(error){setCloneError(error.message||"Could not preview pronunciation rules.");}
    finally{setPronunciationPreviewBusy(false);}
  }
  async function generateClone(){
    if(!cloneText.trim()||!cloneConsent||(!cloneVoiceId&&!cloneFile))return;
    setCloneBusy(true);setCloneError("");setCloneMessage("");setCloneAudioUrl("");setCloneAudioBase64("");
    try{
      let voiceId=cloneVoiceId;
      if(cloneFile){
        const cloneBody=new FormData();
        cloneBody.append("reference_audio",cloneFile);
        cloneBody.append("name",cloneVoiceName.trim()||"My Sanatan Voice");
        cloneBody.append("consent","true");
        const cloneResponse=await fetch(API+"/api/voiceclone/clone",{method:"POST",headers:{"X-Studio-Access-Token":accessToken},body:cloneBody});
        const cloneData=await cloneResponse.json();
        if(!cloneResponse.ok)throw new Error(cloneData.detail||"Voice clone creation failed.");
        voiceId=cloneData.voice?.id;
        if(!voiceId)throw new Error("Sonex did not return a voice ID.");
        const newVoice={id:voiceId,name:cloneData.voice.name||cloneVoiceName.trim()||"My Sanatan Voice"};
        setCloneVoices(current=>[...current.filter(item=>item.id!==voiceId),newVoice]);
        setCloneVoiceId(voiceId);
        setCloneVoiceName(newVoice.name);
        setCloneFile(null);
        setCloneMessage("New voice saved separately. Your previous voice clones are محفوظ. Generating narration…");
      }
      const speechBody=new FormData();
      speechBody.append("voice_id",voiceId);
      speechBody.append("text",cloneText.trim());
      speechBody.append("speed",cloneSpeed);
      speechBody.append("pronunciation_rules",clonePronunciationRules);
      const speechResponse=await fetch(API+"/api/voiceclone/speech",{method:"POST",headers:{"X-Studio-Access-Token":accessToken},body:speechBody});
      const speechData=await speechResponse.json();
      if(!speechResponse.ok)throw new Error(speechData.detail||"Cloned voice narration failed.");
      if(!speechData.audio_data)throw new Error("Voice provider returned no audio data.");
      const binary=atob(speechData.audio_data);
      const bytes=new Uint8Array(binary.length);
      for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
      const mimeType=speechData.mime_type||"audio/wav";
      const audioBlob=new Blob([bytes],{type:mimeType});
      setCloneAudioBase64(speechData.audio_data);
      setCloneAudioMime(mimeType);
      setCloneAudioUrl(URL.createObjectURL(audioBlob));
      setCloneMessage("Your cloned-voice narration is ready. Provider: Sonex Labs Pāṇini. The complete narration was sent in one request to keep your selected cloned voice consistent. "+(speechData.pronunciation_rules_applied?`${speechData.pronunciation_rules_applied} optional pronunciation rule(s) applied.`:"No manual pronunciation rules needed."));
    }catch(e){setCloneError(e.message||"Could not generate cloned voice.");}
    finally{setCloneBusy(false);}
  }
  async function applyCloneEffect(){
    if(!cloneAudioUrl||cloneEffectBusy)return;
    setCloneEffectBusy(true);setCloneEffectError("");
    try{const next=await renderVoiceEffect(cloneAudioUrl,effectPreset,effectIntensity);if(cloneEffectAudioUrl)URL.revokeObjectURL(cloneEffectAudioUrl);setCloneEffectAudioUrl(next);}
    catch(e){setCloneEffectError(e.message||"Could not apply the character effect.");}
    finally{setCloneEffectBusy(false);}
  }
  function downloadCloneEffect(){if(!cloneEffectAudioUrl)return;const a=document.createElement("a");a.href=cloneEffectAudioUrl;a.download=`${audioFileSlug(cloneVoiceName||"my-voice")}_${effectPreset}_effect.wav`;document.body.appendChild(a);a.click();a.remove();}
  async function downloadClone(){
    if(!cloneAudioBase64)return;
    try{
      const extension=cloneAudioMime.includes("mpeg")?"mp3":cloneAudioMime.includes("ogg")?"ogg":"wav";
      const fileName=`${audioFileSlug(cloneVoiceName || cloneText.slice(0,70), "my-cloned-voice")}_narration_${audioFileStamp()}.${extension}`;
      if(Capacitor.isNativePlatform()){
        const file=await Filesystem.writeFile({path:fileName,data:cloneAudioBase64,directory:Directory.Cache});
        await Share.share({title:"My cloned voice narration",text:"Sanatan AI Studio cloned narration",url:file.uri,dialogTitle:"Save or share your narration"});
      }else{
        const link=document.createElement("a");
        link.href=`data:${cloneAudioMime};base64,${cloneAudioBase64}`;
        link.download=fileName;
        document.body.appendChild(link);link.click();link.remove();
      }
      setCloneError("");
    }catch(error){setCloneError(`Could not save narration: ${error.message||"Please try again."}`);}
  }
  async function previewSelectedVoice(){
    if(voicePreviewBusy)return;
    setVoicePreviewBusy(true);setError("");setMessage("");
    try{
      const samples={
        Hindi:"नमस्कार। आप सुन रहे हैं सनातन का रहस्य। आइए, आज एक दिव्य और ज्ञानवर्धक विषय को समझते हैं।",
        English:"Welcome to Sanatan Decoded. Let us explore a timeless story with clarity, warmth and understanding.",
        Hinglish:"Namaskar. Aaj hum Sanatan parampara ke ek rochak aur gyaanvardhak vishay ko samjhenge."
      };
      const response=await studioFetch(API+(voiceProvider==="nvidia"?"/api/voiceover/nvidia":"/api/voiceover/gemini"),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(voiceProvider==="nvidia"?{text:samples[language]||samples.Hindi,language,voice}:{text:samples[language]||samples.Hindi,language,voice:voicePersona==="baby_boy"?"Puck":(voicePersona==="baby_girl"||voicePersona==="child"?"Leda":voice),voice_persona:voicePersona,delivery_style:delivery,pace,emotion,accent})});
      const data=await response.json();
      if(!response.ok)throw new Error(data.detail||"Could not preview this voice.");
      if(!data.audio_data)throw new Error("Voice preview returned no audio.");
      setVoicePreviewUrl("data:"+(data.mime_type||"audio/wav")+";base64,"+data.audio_data);
      setVoicePreviewName(voice);
    }catch(e){setError(e.message||"Could not preview selected voice.");}
    finally{setVoicePreviewBusy(false);}
  }
  async function saveDriveVoiceProfile(){
    if(!nvidiaReferenceFile){setDriveVoiceMessage("Choose a WAV reference first.");return;}
    if(!["Toddler Boy","Toddler Girl"].includes(nvidiaReferenceProfile)){setDriveVoiceMessage("Choose Toddler Boy or Toddler Girl.");return;}
    setDriveVoiceSaving(true);setDriveVoiceMessage("");
    try{
      const form=new FormData();form.append("profile_name",nvidiaReferenceProfile);form.append("audio_prompt",nvidiaReferenceFile,nvidiaReferenceFile.name||"reference.wav");
      const response=await studioFetch(API+"/api/voiceover/nvidia/profiles",{method:"POST",body:form});
      const data=await response.json();if(!response.ok)throw new Error(data.detail||"Could not save voice profile.");
      const list=await studioFetch(API+"/api/voiceover/nvidia/profiles");const profiles=await list.json();if(!list.ok)throw new Error(profiles.detail||"Saved, but list refresh failed.");
      setDriveVoiceProfiles(profiles.profiles||[]);setSelectedDriveVoiceProfile(nvidiaReferenceProfile);setNvidiaReferenceFile(null);setDriveVoiceMessage(nvidiaReferenceProfile+" saved in Google Drive.");
    }catch(e){setDriveVoiceMessage(e.message||"Could not save Drive voice profile.");}
    finally{setDriveVoiceSaving(false);}
  }
  async function generate(){
    if(!textValue.trim()) return;
    if(voiceProvider==="nvidia_zeroshot"&&!selectedDriveVoiceProfile&&!nvidiaReferenceFile){setError("Select a saved Toddler profile or upload a reference WAV.");return;}
    setBusy(true);setError("");setMessage("");setAudioUrl("");setEffectError("");if(effectAudioUrl)URL.revokeObjectURL(effectAudioUrl);setEffectAudioUrl("");
    try{
      let response;
      if(voiceProvider==="nvidia_zeroshot"){
        const form=new FormData();
        form.append("text",textValue);form.append("language",language);form.append("profile_name",selectedDriveVoiceProfile||nvidiaReferenceProfile);
        if(selectedDriveVoiceProfile)form.append("profile_id",selectedDriveVoiceProfile);
        else if(nvidiaReferenceFile)form.append("audio_prompt",nvidiaReferenceFile,nvidiaReferenceFile.name||"reference.wav");
        response=await studioFetch(API+"/api/voiceover/nvidia/zeroshot",{method:"POST",body:form});
      }else{
        response=await studioFetch(API+(voiceProvider==="nvidia"?"/api/voiceover/nvidia":"/api/voiceover/gemini"),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(voiceProvider==="nvidia"?{text:textValue,language,voice}:{text:textValue,language,voice:voicePersona==="baby_boy"?"Puck":(voicePersona==="baby_girl"||voicePersona==="child"?"Leda":voice),voice_persona:voicePersona,delivery_style:delivery,pace,emotion,accent})});
      }
      const data=await response.json();
      if(!response.ok) throw new Error(data.detail||"Voice generation failed.");
      setAudioUrl("data:"+data.mime_type+";base64,"+data.audio_data);
      setMessage("Voice-over ready. Provider: "+(data.provider||(voiceProvider==="nvidia"?"NVIDIA Magpie TTS":"Gemini TTS"))+(data.working_key_slot?" · NVIDIA key slot "+data.working_key_slot:"")+".");
    }catch(e){setError(e.message||"Could not generate audio.");}
    finally{setBusy(false);}
  }
  async function applyVoiceEffect(){
    if(!audioUrl||effectBusy)return;
    setEffectBusy(true);setEffectError("");
    try{const next=await renderVoiceEffect(audioUrl,effectPreset,effectIntensity);if(effectAudioUrl)URL.revokeObjectURL(effectAudioUrl);setEffectAudioUrl(next);}
    catch(e){setEffectError(e.message||"Could not apply the voice effect.");}
    finally{setEffectBusy(false);}
  }
  function download(){
    if(!audioUrl)return;
    const a=document.createElement("a");a.href=audioUrl;a.download=`${audioFileSlug(textValue.slice(0,70))}_${language.toLowerCase()}_${audioFileStamp()}.wav`;document.body.appendChild(a);a.click();a.remove();
  }
  function downloadEffect(){if(!effectAudioUrl)return;const a=document.createElement("a");a.href=effectAudioUrl;a.download=`${audioFileSlug(textValue.slice(0,70))}_${effectPreset}_effect.wav`;document.body.appendChild(a);a.click();a.remove();}
  return <section className="content voice-studio">
    <div className="page-heading"><div className="voice-heading-copy"><div className="eyebrow"><span/> AUDIO PRODUCTION WORKSPACE</div><h1>Your words.<br/><em>Your voice-over.</em></h1><p>Choose male-sounding or female-sounding voice characters, narration mood, pace and Hindi pronunciation. Voice gender labels are approximate voice impressions, not guaranteed speaker identity.</p><div className="voice-divine-caption"><span>ॐ</span> DIVINE VOICE STUDIO <i/></div></div></div>
    <div className="voice-divine-gallery" aria-label="Divine portraits of Mahadev and Maa Durga">
      <figure className="voice-deity-card mahadev-card"><img src="https://commons.wikimedia.org/wiki/Special:FilePath/LORD_SHIVAY.jpg?width=1100" alt="Mahadev Shiva portrait" loading="eager"/><div className="voice-deity-overlay"/><figcaption><span>ॐ नमः शिवाय</span><strong>महादेव</strong></figcaption><i className="voice-card-aura"/></figure>
      <figure className="voice-deity-card durga-card"><img src="https://commons.wikimedia.org/wiki/Special:FilePath/Durga_IDOL.jpg?width=1100" alt="Maa Durga portrait" loading="eager"/><div className="voice-deity-overlay"/><figcaption><span>जय माता दी</span><strong>माँ दुर्गा</strong></figcaption><i className="voice-card-aura"/></figure>
    </div>
    <div className="voice-status-row"><div><AudioLines size={20}/><div><strong>Gemini Text-to-Speech</strong><span>Uses your existing Gemini API configuration. Generation uses your Gemini quota.</span></div></div><span className="voice-free-label">EXISTING ENGINE</span></div>
    <div className="voice-layout"><div className="form-panel">
      <div className="voice-section-title"><Volume2 size={17}/><strong>01 · Create narration</strong></div>
      <label className="field-label">YOUR SCRIPT / DIALOGUE</label>
      <textarea className="text-input voice-textarea" value={textValue} onChange={e=>setTextValue(e.target.value)} placeholder="अपना हिंदी संवाद या narration यहाँ लिखें या paste करें…" maxLength={24000}/>
      <div className="voice-meta"><span>{textValue.length.toLocaleString()} / 24,000 characters</span><button className="text-clear-btn" type="button" onClick={()=>{setTextValue("");setAudioUrl("");setMessage("");setError("");}} disabled={!textValue}> <Trash2 size={13}/> Clear full text</button></div>
      <div className="voice-gender-picker">
        <label className="field-label">CHOOSE VOICE GENDER</label>
        <div className="voice-gender-buttons">
          <button type="button" className={gender==="Male"?"gender-choice active":"gender-choice"} onClick={()=>{setGender("Male");if(voiceProvider==="gemini")setVoice("Charon");setVoicePreviewUrl("");setVoicePreviewName("");setAudioUrl("");setEffectAudioUrl("");}}>♂ MALE</button>
          <button type="button" className={gender==="Female"?"gender-choice active":"gender-choice"} onClick={()=>{setGender("Female");if(voiceProvider==="gemini")setVoice("Gacrux");setVoicePreviewUrl("");setVoicePreviewName("");setAudioUrl("");setEffectAudioUrl("");}}>♀ FEMALE</button>
          <button type="button" className={gender==="None"?"gender-choice active":"gender-choice"} onClick={()=>{setGender("None");setVoicePreviewUrl("");setVoicePreviewName("");setAudioUrl("");setEffectAudioUrl("");}}>AUTO / NONE</button>
        </div>
      </div>
      <div className="two-fields">
        <div><label className="field-label">VOICE ENGINE</label><select className="text-input" value={voiceProvider} onChange={e=>{setVoiceProvider(e.target.value);setVoicePreviewUrl("");setAudioUrl("");setEffectAudioUrl("");}}><option value="gemini">Gemini 3.8 Flash TTS · toddler mode</option><option value="nvidia">NVIDIA Magpie TTS · built-in voices</option><option value="nvidia_zeroshot">NVIDIA Magpie ZeroShot · reference voice</option></select></div>
        <div><label className="field-label">LANGUAGE</label><select className="text-input" value={language} onChange={e=>{setLanguage(e.target.value);setVoicePreviewUrl("");setVoicePreviewName("");setAudioUrl("");setEffectAudioUrl("");setMessage("");}}><option>Hindi</option><option>English</option><option>Hinglish</option></select></div>
        <div><label className="field-label">VOICE GENDER</label><select className="text-input" value={gender} onChange={e=>{const g=e.target.value;setGender(g);if(g==="Male")setVoice("Charon");else if(g==="Female")setVoice("Gacrux");}}><option value="None">Auto / None — don't filter by gender</option><option value="Male">Male voice</option><option value="Female">Female voice</option></select></div>
      </div>
      {voiceProvider==="nvidia"&&<p className="voice-hint">{nvidiaVoiceStatus||"NVIDIA voice catalog has not loaded yet."} Male/Female filters apply only when NVIDIA explicitly labels a voice gender; otherwise all voices remain visible rather than guessing.</p>}
      {voiceProvider==="nvidia_zeroshot"&&<div className="form-panel" style={{marginTop:12}}>
        <div className="voice-section-title"><Mic2 size={17}/><strong>NVIDIA ZeroShot · Reference voice</strong></div>
        <p className="voice-hint">Use a clean 3–5 second WAV reference. The service conditions each generation on this sample; it does not create a permanent NVIDIA speaker ID.</p>
        <p className="voice-hint">{nvidiaZeroShotStatus}</p>
        <label className="field-label">SAVED TODDLER PROFILE · GOOGLE DRIVE</label>
        <select className="text-input" value={selectedDriveVoiceProfile} onChange={e=>setSelectedDriveVoiceProfile(e.target.value)}>
          <option value="">Choose saved profile…</option>
          {driveVoiceProfiles.map(item=><option key={item.profile_name} value={item.profile_name}>{item.profile_name}</option>)}
        </select>
        <label className="field-label">SAVE / REPLACE PROFILE REFERENCE</label>
        <select className="text-input" value={nvidiaReferenceProfile} onChange={e=>setNvidiaReferenceProfile(e.target.value)}><option>Toddler Boy</option><option>Toddler Girl</option></select>
        <input className="text-input" type="file" accept=".wav,audio/wav" onChange={e=>setNvidiaReferenceFile(e.target.files?.[0]||null)}/>
        <button className="secondary-btn" type="button" onClick={saveDriveVoiceProfile} disabled={driveVoiceSaving||!nvidiaReferenceFile}>{driveVoiceSaving?"Saving to Drive…":"Save toddler reference to Google Drive"}</button>
        {nvidiaReferenceFile&&<p className="voice-hint">Selected: {nvidiaReferenceFile.name} · {(nvidiaReferenceFile.size/1024).toFixed(0)} KB.</p>}
        {driveVoiceMessage&&<p className="voice-hint" role="status">{driveVoiceMessage}</p>}
        <p className="voice-hint">Saved references are reused automatically; upload only when first saving or replacing a profile.</p>}
      </div>}
      {voiceProvider!=="nvidia_zeroshot"&&<>
      <label className="field-label">{voiceProvider==="nvidia"?"NVIDIA MAGPIE VOICE ID":"VOICE CHARACTER ("+(gender==="None"?"ALL SPEAKERS":gender.toUpperCase()+"-SOUNDING OPTIONS")+")"}</label>
      <select className="text-input" value={voiceProvider==="gemini"&&voicePersona!=="natural"?"persona:"+voicePersona:voice} onChange={e=>{
        const selected=e.target.value;
        if(selected.startsWith("persona:")){
          const persona=selected.slice(8);
          setVoicePersona(persona);
          setGender("None");
          if(persona==="baby_boy")setVoice("Puck");
          else if(persona==="baby_girl"||persona==="child")setVoice("Leda");
        }else{
          setVoice(selected);
          setVoicePersona("natural");
        }
        setVoicePreviewUrl("");setVoicePreviewName("");setAudioUrl("");setEffectAudioUrl("");setMessage("");setError("");
      }}>
        {voiceProvider==="nvidia"?(gender==="None"||!nvidiaVoices.some(item=>nvidiaVoiceGender(item.name)!=="Unknown")?nvidiaVoices:nvidiaVoices.filter(item=>nvidiaVoiceGender(item.name)===gender)).map(item=><option key={item.name} value={item.name}>{item.speaker} · {item.emotion} · {item.locale.toUpperCase()}{nvidiaVoiceGender(item.name)==="Unknown"?" · gender not specified":""}</option>):voices.filter(([name])=>gender==="None"|| (gender==="Male"?["Achird","Algenib","Algieba","Alnilam","Charon","Enceladus","Fenrir","Iapetus","Orus","Puck","Rasalgethi","Sadachbia","Sadaltager","Schedar","Umbriel","Zubenelgenubi"]:["Achernar","Aoede","Autonoe","Callirrhoe","Despina","Erinome","Gacrux","Kore","Laomedeia","Leda","Pulcherrima","Sulafat","Vindemiatrix","Zephyr"]).includes(name)).map(([name,desc])=><option key={name} value={name}>{gender==="None"?"Gemini speaker":gender==="Male"?"Male-sounding":"Female-sounding"} · {name} · {desc}</option>)}
        {voiceProvider==="gemini"&&<optgroup label="Gemini AI character voices · prompt-directed">
          <option value="persona:baby_boy">Toddler Boy · 3–4 years · natural Hindi</option>
          <option value="persona:baby_girl">Toddler Girl · 3–4 years · natural Hindi</option>
          <option value="persona:child">Child narrator · curious, clear, expressive</option>
          <option value="persona:whisper">Whisper · very soft, close-mic, no echo</option>
          <option value="persona:rishi">Rishi / sage · mature, calm, resonant, natural</option>
          <option value="persona:elder">Elderly man · aged, warm, clear</option>
          <option value="persona:rakshas">Rakshas · deep, rough, powerful, intelligible</option>
          <option value="persona:friendly_adult">Friendly adult · relaxed conversational</option>
        </optgroup>}
      </select>
      {voiceProvider==="gemini"&&<p className="voice-hint"><strong>Gemini toddler mode:</strong> Choose Toddler Boy or Toddler Girl directly in this same Voice Character list. It automatically selects the required Gemini base speaker and sends the toddler performance direction together—no second dropdown can override it. This is prompt-directed generation, not a stored custom voice ID.</p>}
      {voiceProvider!=="gemini"&&<p className="voice-hint"><strong>NVIDIA limitation:</strong> Character performance presets are Gemini-only; NVIDIA uses its selected provider voice.</p>}

      <div className="voice-character-library">
        <div className="voice-section-title"><Sparkles size={16}/><strong>VOICE CHARACTER LIBRARY</strong></div>
        <p className="voice-hint">Save a complete character setup on this device and reuse it in future stories. This stores voice settings, not an audio recording or a cloned person's voice.</p>
        <div className="two-fields">
          <input className="text-input" value={characterProfileName} onChange={e=>setCharacterProfileName(e.target.value)} placeholder="Character name (e.g. Bal Hanuman)" maxLength={60}/>
          <button className="secondary-btn" type="button" onClick={saveCharacterProfile} disabled={!characterProfileName.trim()}>Save character</button>
        </div>
        {savedCharacterProfiles.length>0&&<div className="two-fields">
          <select className="text-input" value={selectedCharacterProfile} onChange={e=>loadCharacterProfile(e.target.value)}>
            <option value="">Choose saved character…</option>
            {savedCharacterProfiles.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <button className="text-clear-btn" type="button" onClick={deleteCharacterProfile} disabled={!selectedCharacterProfile}><Trash2 size={13}/> Delete saved</button>
        </div>}
        <span className="voice-hint">{savedCharacterProfiles.length} saved character profile(s) · stored locally on this device</span>
      </div>
      <div className="voice-preview-actions">
        <button className="secondary-btn voice-preview-btn" type="button" onClick={previewSelectedVoice} disabled={voicePreviewBusy}>{voicePreviewBusy?<LoaderCircle className="spin" size={15}/>:<Play size={15}/>} {voicePreviewBusy?"Creating preview…":"Preview selected voice"}</button>
        <span>{voiceProvider==="nvidia"?"Short sample · NVIDIA API quota may apply":"Short sample · Uses Gemini quota"}</span>
      </div>
      {voicePreviewUrl&&<div className="voice-preview-player"><strong>{voicePreviewName} · Voice sample</strong><audio controls src={voicePreviewUrl} preload="metadata"/></div>}
      <div className="two-fields">
        <div><label className="field-label">NARRATION STYLE</label><select className="text-input" value={delivery} onChange={e=>setDelivery(e.target.value)}>
          <option value="documentary">Premium documentary</option><option value="devotional">Devotional / saintly</option><option value="storytelling">Emotional storytelling</option><option value="cinematic">Cinematic deep narration</option><option value="conversational">Natural conversational</option><option value="news">News presenter</option><option value="explainer">Energetic explainer</option><option value="suspense">Suspense / mystery</option><option value="soothing">Soft and soothing</option><option value="children">Friendly children’s story</option><option value="trailer">Powerful trailer voice</option>
        </select></div>
        <div><label className="field-label">SPEAKING PACE</label><select className="text-input" value={pace} onChange={e=>setPace(e.target.value)}><option value="slow">Slow and clear</option><option value="measured">Measured with pauses</option><option value="conversational">Natural conversation</option><option value="brisk">Brisk and lively</option></select></div>
      </div>
      <div className="two-fields">
        <div><label className="field-label">EMOTION / EXPRESSION</label><select className="text-input" value={emotion} onChange={e=>setEmotion(e.target.value)}><option value="warm">Warm and human</option><option value="devotional">Devotional reverence</option><option value="serious">Serious and authoritative</option><option value="joyful">Joyful and uplifting</option><option value="dramatic">Dramatic and intense</option><option value="gentle">Gentle and soothing</option><option value="neutral">Neutral and balanced</option></select></div>
        <div><label className="field-label">HINDI PRONUNCIATION</label><select className="text-input" value={accent} onChange={e=>setAccent(e.target.value)}><option>Indian Hindi</option><option>Neutral Hindi</option></select></div>
      </div>
      <p className="voice-hint">Tip: Try Charon for a deep male narration or Gacrux for a mature female narration.</p>
      <button className="primary-btn voice-generate" type="button" onClick={generate} disabled={busy||!textValue.trim()||(voiceProvider==="nvidia_zeroshot"&&!selectedDriveVoiceProfile&&!nvidiaReferenceFile)}>{busy?<LoaderCircle className="spin" size={16}/>:<Sparkles size={16}/>} {busy?"Generating voice…":"Generate voice-over"}</button>
      {voiceProvider==="nvidia_zeroshot"&&!selectedDriveVoiceProfile&&!nvidiaReferenceFile&&<p className="voice-hint" role="status">Save a Toddler Boy/Girl reference to Google Drive, or upload a temporary WAV.</p>}
      {message&&<div className="notice" role="status">{message}</div>}{error&&<div className="notice" role="alert">{error}</div>}
      {audioUrl&&<div className="audio-result"><strong>Voice-over preview · Original</strong><audio controls src={audioUrl}/><button className="secondary-btn" onClick={download}><Download size={15}/> Download original WAV</button></div>}
      <div className="form-panel voice-effects-panel">
        <div className="voice-section-title"><Sparkles size={17}/><strong>04 · Character Voice Effects</strong></div>
        {!audioUrl&&<p className="clone-intro">Generate a voice-over first. Character effects will be ready here as soon as the original audio is created.</p>}
        <p className="clone-intro">Apply local audio effects in your browser. No extra API call, no paid service and no additional TTS quota.</p>
        <div className="voice-section-title"><strong>Step 2 · Optional audio filter</strong></div>
        <p className="clone-intro"><strong>Important:</strong> These are effects applied after narration is generated. They do not change Charon into a real girl/boy speaker. “Girl/Boy” here only shifts pitch slightly. To choose the actual Gemini speaker, use Voice character and Voice persona above.</p>
        <label className="field-label">CHOOSE AUDIO EFFECT</label>
        <select className="text-input" value={effectPreset} onChange={e=>setEffectPreset(e.target.value)}>
          <optgroup label="Pitch filters · not AI character voices">
            <option value="girl_voice">Pitch up · feminine tint</option><option value="boy_voice">Pitch slightly up · youthful tint</option><option value="kid">Higher pitch · cartoonish</option><option value="child">Child-like pitch filter</option><option value="chipmunk">Chipmunk · very high pitch</option><option value="bee">Bee · buzzy pitch</option>
          </optgroup>
          <optgroup label="Voice tone">
            <option value="deep">Deep powerful voice</option><option value="sage">Elderly sage tone</option>
          </optgroup>
          <optgroup label="Voice transformations">
            <option value="telephone">Telephone</option><option value="helium">Helium</option><option value="hexafluoride">Hexa Fluoride</option><option value="underwater">Under water</option><option value="radio">Radio</option>
          </optgroup>
          <optgroup label="Speed">
            <option value="fast">Fast</option><option value="slow">Slow</option>
          </optgroup>
          <optgroup label="Audio and music">
            <option value="karaoke">Karaoke</option><option value="bass_booster">Bass Booster</option><option value="bass">Bass</option><option value="mid">Mid</option><option value="music">Music bed (mix separately)</option>
          </optgroup>
          <optgroup label="Creative characters">
            <option value="monster">Monster</option><option value="cave">Cave</option><option value="alien">Alien</option><option value="giant">Giant</option><option value="devil">Devil</option><option value="death">Death</option><option value="divine">Divine echo</option><option value="clean">Natural / Clean</option>
          </optgroup>
        </select>
        <label className="field-label">EFFECT STRENGTH · {effectIntensity==="1"?"Normal":effectIntensity==="0.65"?"Subtle":"Powerful"}</label>
        <input className="text-input" type="range" min="0.65" max="1.35" step="0.05" value={effectIntensity} onChange={e=>setEffectIntensity(e.target.value)}/>
        <button className="secondary-btn" type="button" onClick={applyVoiceEffect} disabled={!audioUrl||effectBusy}>{effectBusy?<LoaderCircle className="spin" size={15}/>:<AudioLines size={15}/>} {effectBusy?"Applying effect locally…":"Apply voice effect"}</button>
        {effectError&&<div className="notice">{effectError}</div>}
        {effectAudioUrl&&<div className="audio-result"><strong>Processed character voice · {effectPreset}</strong><audio controls src={effectAudioUrl}/><button className="secondary-btn" type="button" onClick={downloadEffect}><Download size={15}/> Download effected WAV</button></div>}
      </div>
      
    </div><div className="voice-side">
      <div className="form-panel clone-panel"><div className="voice-section-title"><Mic2 size={17}/><strong>02 · Voice cloning</strong></div>
        <p>Adam and Marcus are ElevenLabs voice names, not Gemini voices. Exact matching requires those specific voice models. This Studio offers different Gemini voice characters and richer performance direction; it does not clone or impersonate those voices.</p>
        <div className="clone-disabled"><ShieldCheck size={19}/><div><strong>Adam / Marcus-style direction</strong><span>The new controls guide emotion, pacing, accent and narration style. They improve direction, but Gemini may still sound synthetic in some passages.</span></div></div>
      </div>
      <div className="clone-setup">
        <div className="voice-section-title"><Mic2 size={17}/><strong>03 · My Voice Clone</strong></div>
        <label className="field-label">PRIVATE STUDIO ACCESS KEY</label>
        <input className="text-input" type="password" autoComplete="current-password" value={accessInput} onChange={e=>setAccessInput(e.target.value)} placeholder="Paste the key you set in Render"/>
        <button className="secondary-btn" type="button" onClick={unlockVoiceStudio} disabled={!accessInput.trim()||cloneProfileLoading}>Unlock voice cloning</button>
        {accessUnlocked&&<div className="notice">Voice cloning access verified for this session.</div>}
        <p className="clone-intro">For the closest voice match, use a clean 20–30 second recording: one speaker, quiet room, no music or echo, phone held steadily about a hand-width away. Speak naturally in the same tone you want in your narration. Your sample is sent to Sonex when you create the clone; the Studio does not store the raw recording in its project database.</p>
        <div className="clone-disabled"><ShieldCheck size={19}/><div><strong>Sonex Labs · Pāṇini voice engine</strong><span>Hindi, Hinglish and other supported languages. Your API key stays on the secure backend and is never exposed in this app.</span></div></div>
        <label className="field-label">SAVED VOICE CLONES</label>
        {cloneVoices.length>0?<select className="text-input" value={cloneVoiceId} onChange={e=>{const chosen=cloneVoices.find(item=>item.id===e.target.value);setCloneVoiceId(e.target.value);if(chosen)setCloneVoiceName(chosen.name);setCloneFile(null);}}>
          {cloneVoices.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>:<p className="clone-intro">Abhi koi saved clone nahi hai. Pehli voice upload karke clone banayein.</p>}
        {cloneVoices.length>0&&<button className="secondary-btn" type="button" onClick={deleteSelectedClone} disabled={cloneDeleteBusy||cloneBusy||cloneProfileLoading}>{cloneDeleteBusy?<LoaderCircle className="spin" size={15}/>:<Trash2 size={15}/>} {cloneDeleteBusy?"Deleting…":"Delete selected saved voice"}</button>}
        <p className="clone-intro">Delete karne par selected custom voice Sonex account aur Studio saved list dono se permanently remove hogi. Yeh action undo nahi ho sakta.</p>
        <label className="field-label">ADD ANOTHER VOICE CLONE</label>
        <input className="text-input" type="text" maxLength="80" value={cloneVoiceName} onChange={e=>setCloneVoiceName(e.target.value)} placeholder="Is voice ka naam, jaise Female Narrator"/>
        <input className="text-input" type="file" accept="audio/wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,audio/*" onChange={e=>{const file=e.target.files?.[0]||null;if(file&&file.size>20*1024*1024){setCloneFile(null);setCloneError("Voice sample is larger than 20 MB. Please choose a smaller audio file.");e.target.value="";return;}setCloneFile(file);setCloneError("");}}/>
        <p className="clone-intro">WAV / MP3 / M4A / OGG · Max 20 MB. Sonex requires at least 10 seconds of clear speech. Uploading creates a separate saved clone; existing clones are not replaced.</p>
        {cloneProfileLoading&&<div className="clone-disabled"><LoaderCircle className="spin" size={19}/><div><strong>Checking saved voice profile…</strong><span>Loading your existing clone from secure Studio storage.</span></div></div>}
        
        <label className="field-label">NARRATION TO SPEAK IN YOUR VOICE</label>
        <textarea className="text-input clone-narration-textarea" rows="6" maxLength={5000} value={cloneText} onChange={e=>setCloneText(e.target.value)} placeholder="अपना पूरा हिंदी narration यहाँ लिखें…"/>
        <div className="clone-text-tools"><span>{cloneText.length.toLocaleString()} characters</span><button className="text-clear-btn" type="button" onClick={()=>{setCloneText("");setPronunciationPreview(null);setCloneAudioUrl("");setCloneAudioBase64("");setCloneMessage("");setCloneError("");}} disabled={!cloneText}><Trash2 size={13}/> Clear full text</button></div>
        <div className="pronunciation-helper">
          <label className="field-label">HINDI PRONUNCIATION FIXER · YOUR VOICE STAYS THE SAME</label>
          <p className="clone-intro">अगर कोई शब्द गलत बोला जाता है, तो यहाँ उसका लिखित रूप और बोलने वाला रूप लिखें। उदाहरण के लिए, “महादेव” गलत सुनाई दे तो <strong>महादेव =&gt; महा देव</strong> आज़माएँ। सिर्फ़ वही शब्द बदले जाएँगे; आपकी चुनी हुई cloned voice नहीं बदलेगी।</p>
          <textarea className="text-input" rows="3" value={clonePronunciationRules} onChange={e=>setClonePronunciationRules(e.target.value)} placeholder={"महादेव => महा देव\nकालभैरव => काल भैरव\nत्र्यम्बकम् => त्र्यम्बकं\n# हर लाइन में: सही लिखा शब्द => बोलने का रूप"} />
          <p className="clone-intro">एक लाइन में एक नियम। पहले “Preview pronunciation” दबाकर देखें कि बदला हुआ टेक्स्ट सही है। फिर छोटा sample सुनें। भाव और ठहराव के लिए विराम-चिह्न लगाएँ—अल्पविराम पर छोटा ठहराव, पूर्णविराम पर लंबा ठहराव। Sonex में अलग emotion/style preset नहीं है; आवाज़ का अंदाज़ मुख्यतः लिखे हुए टेक्स्ट और punctuation से प्रभावित होता है।</p>
          <button className="secondary-btn pronunciation-preview-btn" type="button" onClick={previewPronunciation} disabled={!accessUnlocked||!cloneText.trim()||pronunciationPreviewBusy}>{pronunciationPreviewBusy?<LoaderCircle className="spin" size={15}/>:<AudioLines size={15}/>} {pronunciationPreviewBusy?"Checking rules…":"Preview pronunciation (free)"}</button>
          {pronunciationPreview&&<div className="pronunciation-preview-result" role="status"><div className="preview-result-heading"><strong>Text preview</strong><span>{pronunciationPreview.rules_applied} rule(s) matched</span></div><p>{pronunciationPreview.preview_text}</p>{pronunciationPreview.ignored_lines?.length>0&&<small>{pronunciationPreview.ignored_lines.length} invalid or duplicate line(s) ignored.</small>}<small>No voice engine was called; no generation quota used.</small></div>}
        </div>
        <label className="clone-consent"><input type="checkbox" checked={cloneConsent} onChange={e=>setCloneConsent(e.target.checked)}/> I confirm this is my own voice recording and I authorize its use to generate speech in my voice.</label>
        <button className="primary-btn voice-generate" type="button" onClick={generateClone} disabled={!accessUnlocked||cloneBusy||cloneProfileLoading||!cloneText.trim()||!cloneConsent||(!cloneVoiceId&&!cloneFile)}>{cloneBusy?<LoaderCircle className="spin" size={16}/>:<Mic2 size={16}/>} {cloneBusy?"Creating / generating…":cloneFile?"Add new clone & generate narration":"Generate in selected voice"}</button>
        {cloneAudioUrl&&<div className="audio-result"><strong>Your cloned-voice preview · Original</strong><audio controls src={cloneAudioUrl}/><button className="secondary-btn" type="button" onClick={downloadClone}><Download size={15}/> Save / Share narration</button></div>}
        {cloneAudioUrl&&<div className="form-panel voice-effects-panel">
          <div className="voice-section-title"><Sparkles size={17}/><strong>Character effects for your cloned voice</strong></div>
          <label className="field-label">USE THE SELECTED CHARACTER SOUND</label>
          <select className="text-input" value={effectPreset} onChange={e=>setEffectPreset(e.target.value)}>
            <optgroup label="Pitch filters · not AI character voices">
              <option value="girl_voice">Pitch up · feminine tint</option><option value="boy_voice">Pitch slightly up · youthful tint</option><option value="kid">Higher pitch · cartoonish</option><option value="child">Child-like pitch filter</option><option value="chipmunk">Chipmunk · very high pitch</option><option value="bee">Bee · buzzy pitch</option>
            </optgroup>
            <optgroup label="Voice tone">
              <option value="deep">Deep powerful voice</option><option value="sage">Elderly sage</option>
            </optgroup>
            <optgroup label="Voice transformations">
              <option value="telephone">Telephone</option><option value="helium">Helium</option><option value="hexafluoride">Hexa Fluoride</option><option value="underwater">Under water</option><option value="radio">Radio</option>
            </optgroup>
            <optgroup label="Speed">
              <option value="fast">Fast</option><option value="slow">Slow</option>
            </optgroup>
            <optgroup label="Audio and music">
              <option value="karaoke">Karaoke</option><option value="bass_booster">Bass Booster</option><option value="bass">Bass</option><option value="mid">Mid</option><option value="music">Music bed (mix separately)</option>
            </optgroup>
            <optgroup label="Creative characters">
              <option value="monster">Monster</option><option value="cave">Cave</option><option value="alien">Alien</option><option value="giant">Giant</option><option value="devil">Devil</option><option value="death">Death</option><option value="divine">Divine echo</option><option value="clean">Natural / Clean</option>
            </optgroup>
          </select>
        <label className="field-label">EFFECT STRENGTH · {effectIntensity==="1"?"Normal":effectIntensity==="0.65"?"Subtle":"Powerful"}</label>
        <input className="text-input" type="range" min="0.65" max="1.35" step="0.05" value={effectIntensity} onChange={e=>setEffectIntensity(e.target.value)}/>
          <button className="secondary-btn" type="button" onClick={applyCloneEffect} disabled={cloneEffectBusy}>{cloneEffectBusy?<LoaderCircle className="spin" size={15}/>:<AudioLines size={15}/>} {cloneEffectBusy?"Applying locally…":"Apply effect locally"}</button>
          {cloneEffectError&&<div className="notice">{cloneEffectError}</div>}
          {cloneEffectAudioUrl&&<div className="audio-result"><strong>Processed cloned voice · {effectPreset}</strong><audio controls src={cloneEffectAudioUrl}/><button className="secondary-btn" type="button" onClick={downloadCloneEffect}><Download size={15}/> Download effected WAV</button></div>}
        </div>}
        {cloneMessage&&<div className="notice">{cloneMessage}</div>}{cloneError&&<div className="notice">{cloneError}</div>}
      </div>
      <div className="note-card"><ShieldCheck size={17}/><div><strong>Privacy & consent</strong><p>Only use your own voice or a voice you have explicit permission to clone. Samples are processed in memory by this API bridge and are not written to the Studio database.</p></div></div>
    </div></div>
  </section>;
}
