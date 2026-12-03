import { useState } from "react";
import { AudioLines, Download, LoaderCircle, Mic2, ShieldCheck, Sparkles, Volume2 } from "lucide-react";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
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

export default function VoiceoverStudio() {
  const [textValue,setTextValue]=useState("");
  const [language,setLanguage]=useState("Hindi");
  const [voice,setVoice]=useState("Gacrux");
  const [speed,setSpeed]=useState("normal");
  const [audioUrl,setAudioUrl]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");

  async function generate(){
    if(!textValue.trim()) return;
    setBusy(true);setError("");setMessage("");setAudioUrl("");
    try{
      const response=await fetch(API+"/api/voiceover/gemini",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:textValue,language,voice,delivery_style:speed})});
      const data=await response.json();
      if(!response.ok) throw new Error(data.detail||"Voice generation failed.");
      setAudioUrl("data:"+data.mime_type+";base64,"+data.audio_data);
      setMessage("Voice-over ready. Provider: Gemini TTS.");
    }catch(e){setError(e.message||"Could not generate audio.");}
    finally{setBusy(false);}
  }
  function download(){
    if(!audioUrl)return;
    const a=document.createElement("a");a.href=audioUrl;a.download="voiceover.wav";document.body.appendChild(a);a.click();a.remove();
  }
  return <section className="content voice-studio">
    <div className="page-heading"><div className="eyebrow"><span/> AUDIO PRODUCTION WORKSPACE</div><h1>Your words.<br/><em>Your voice-over.</em></h1><p>A dedicated, free-first voice workspace powered by the Gemini TTS already configured for your Studio. No ElevenLabs connection.</p></div>
    <div className="voice-status-row"><div><AudioLines size={20}/><div><strong>Gemini Text-to-Speech</strong><span>Uses your existing Gemini API configuration. Generation uses your Gemini quota.</span></div></div><span className="voice-free-label">EXISTING ENGINE</span></div>
    <div className="voice-layout"><div className="form-panel">
      <div className="voice-section-title"><Volume2 size={17}/><strong>01 · Create narration</strong></div>
      <label className="field-label">YOUR SCRIPT / DIALOGUE</label>
      <textarea className="text-input voice-textarea" value={textValue} onChange={e=>setTextValue(e.target.value)} placeholder="अपना हिंदी संवाद या narration यहाँ लिखें या paste करें…" maxLength={24000}/>
      <div className="voice-meta"><span>{textValue.length.toLocaleString()} / 24,000 characters</span><span>Proofread your script before generating</span></div>
      <div className="two-fields">
        <div><label className="field-label">LANGUAGE</label><select className="text-input" value={language} onChange={e=>setLanguage(e.target.value)}><option>Hindi</option><option>English</option><option>Hinglish</option></select></div>
        <div><label className="field-label">VOICE</label><select className="text-input" value={voice} onChange={e=>setVoice(e.target.value)}>{voices.map(([name,desc])=><option key={name} value={name}>{name} · {desc}</option>)}</select></div>
      </div>
      <label className="field-label">DELIVERY STYLE</label>
      <select className="text-input" value={speed} onChange={e=>setSpeed(e.target.value)}><option value="normal">Natural narration</option><option value="calm">Calm and measured</option><option value="energetic">Energetic and expressive</option></select>
      <button className="primary-btn voice-generate" type="button" onClick={generate} disabled={busy||!textValue.trim()}>{busy?<LoaderCircle className="spin" size={16}/>:<Sparkles size={16}/>} {busy?"Generating voice…":"Generate voice-over"}</button>
      {audioUrl&&<div className="audio-result"><strong>Voice-over preview</strong><audio controls src={audioUrl}/><button className="secondary-btn" onClick={download}><Download size={15}/> Download WAV</button></div>}
      {message&&<div className="notice">{message}</div>}{error&&<div className="notice">{error}</div>}
    </div><div className="voice-side">
      <div className="form-panel clone-panel"><div className="voice-section-title"><Mic2 size={17}/><strong>02 · Voice cloning</strong></div>
        <p>Gemini TTS does not provide voice cloning through the current Studio integration. I have not connected a paid cloning service or enabled any paid usage.</p>
        <div className="clone-disabled"><ShieldCheck size={19}/><div><strong>Paid services kept out</strong><span>We can explore a local, open-source cloning engine later, but it may require a capable computer and setup. It is not enabled yet.</span></div></div>
      </div>
      <div className="note-card"><ShieldCheck size={17}/><div><strong>Free-first setup</strong><p>No ElevenLabs API key, subscription, or voice-cloning charge. Gemini usage is still subject to the quota and terms of your Google AI account.</p></div></div>
    </div></div>
  </section>;
}
