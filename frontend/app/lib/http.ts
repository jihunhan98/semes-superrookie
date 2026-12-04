import { BACKEND } from "./api";
export class ApiError extends Error { constructor(message:string, readonly status:number){super(message);} }
export async function http<T>(path:string, init:RequestInit={}, signal?:AbortSignal):Promise<T>{
  const controller=new AbortController();
  const timeoutMs=/\/(confirm|retry|bundle)/.test(path)?60000:25000;
  const timer=setTimeout(()=>controller.abort(new DOMException("Timeout","TimeoutError")),timeoutMs);
  const onAbort=()=>controller.abort(signal?.reason);
  if(signal){if(signal.aborted)controller.abort(signal.reason);else signal.addEventListener("abort",onAbort,{once:true});}
  let response:Response;
  try{
    response=await fetch(`${BACKEND}${path}`,{...init,signal:controller.signal,headers:{"Content-Type":"application/json",...init.headers}});
  }catch(err){
    clearTimeout(timer);signal?.removeEventListener("abort",onAbort);
    if(signal?.aborted)throw err;
    if((err instanceof DOMException&&err.name==="TimeoutError")||controller.signal.aborted){
      throw new ApiError("서버 응답 시간이 초과되었습니다. 잠시 후 다시 시도해주세요.",504);
    }
    throw new ApiError("서버에 연결할 수 없습니다. 백엔드 실행 상태와 네트워크를 확인해주세요.",0);
  }
  clearTimeout(timer);signal?.removeEventListener("abort",onAbort);
  if(!response.ok){let message=`요청 실패 (${response.status})`;try{message=(await response.json()).message??message;}catch{}throw new ApiError(message,response.status);}
  if(response.status===204)return undefined as T;return response.json() as Promise<T>;
}
